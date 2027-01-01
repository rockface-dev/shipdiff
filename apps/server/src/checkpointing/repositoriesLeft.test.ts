// oxlint-disable effecttsgo/node-builtin-import -- Real repositories, and files with real times.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { findRepositoriesLeft } from "./repositoriesLeft.ts";

const layer = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
);

it.live("tells of the repositories in which something changed since, and of no other", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "repositories-left-" }),
    );
    const at = (path: string) => NodePath.join(cwd, path);
    const git = (folder: string, ...args: ReadonlyArray<string>) =>
      NodeChildProcess.execFileSync(
        "git",
        ["-C", at(folder), "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
        { encoding: "utf8", stdio: "pipe" },
      );
    const write = (path: string, text: string) => {
      NodeFS.mkdirSync(NodePath.dirname(at(path)), { recursive: true });
      NodeFS.writeFileSync(at(path), text);
    };
    const repository = (folder: string) => {
      write(`${folder}/a.txt`, "start\n");
      write(`${folder}/gone/b.txt`, "start\n");
      git(folder, "init", "-b", "main");
      git(folder, "add", "--all");
      git(folder, "commit", "-m", "initial");
    };
    const names = [
      "edited",
      "deep/in/it/deleted from",
      "new file",
      "without its new file",
      "committed in",
      "taken in",
      "ignored",
      "put back",
      "excluded",
      "untouched",
      "edited before",
    ];
    git(".", "init", "-b", "main");
    write(".gitignore", "/ignored\n");
    for (const name of names) repository(name);
    repository("without a commit");
    NodeFS.rmSync(at("without a commit/.git"), { recursive: true });
    git("without a commit", "init", "-b", "main");
    git(".", "add", ".gitignore", "taken in");
    // A submodule that is not checked out: an empty folder.
    const head = git("edited", "rev-parse", "HEAD").trim();
    git(".", "update-index", "--add", "--cacheinfo", `160000,${head},empty`);
    NodeFS.mkdirSync(at("empty"));
    git(".", "commit", "-m", "initial");
    write("edited before/a.txt", "before\n");
    // A partial clone whose ignore file is neither on disk nor in its store: Git would fetch it, by
    // the program that the configuration in there names.
    write("edited before/.gitignore", "nothing\n");
    git("edited before", "add", ".gitignore");
    git("edited before", "commit", "-m", "rules");
    const rules = git("edited before", "rev-parse", "HEAD:.gitignore").trim();
    git("edited before", "update-index", "--skip-worktree", ".gitignore");
    NodeFS.rmSync(at("edited before/.gitignore"));
    NodeFS.rmSync(at(`edited before/.git/objects/${rules.slice(0, 2)}/${rules.slice(2)}`));
    write("edited before/new.txt", "before\n");
    // Git has neither of these, so no list of names tells that one of them went.
    write("without its new file/gone/new.txt", "before\n");
    write("untouched/gone/new.txt", "before\n");
    for (const [key, value] of [
      ["core.repositoryFormatVersion", "1"],
      ["extensions.partialClone", "far"],
      ["remote.far.promisor", "true"],
      ["remote.far.url", at("edited")],
      ["remote.far.uploadpack", `touch '${at("has run")}'; false`],
    ] as const) {
      git("edited before", "config", key, value);
    }

    // Until a new file gets a later time than any from before.
    const later = (than: number) => {
      const touch = () => {
        write("now", "");
        return NodeFS.statSync(at("now")).ctimeMs;
      };
      return Effect.promise(() => expect.poll(touch, { interval: 2 }).toBeGreaterThan(than)).pipe(
        Effect.map(touch),
      );
    };
    const since = yield* later(NodeFS.statSync(at("edited before/new.txt")).ctimeMs);
    yield* later(since);
    const { driver } = yield* (yield* VcsDriverRegistry.VcsDriverRegistry).resolve({ cwd });
    const checkpoint = { cwd, checkpointRef: CheckpointRef.make("refs/t3/checkpoints/left/0") };
    yield* driver.checkpoints.captureCheckpoint(checkpoint);
    for (const name of ["edited", "taken in", "ignored", "put back", "excluded"]) {
      write(`${name}/a.txt`, "after\n");
    }
    write("without a commit/a.txt", "after\n");
    write("new file/new.txt", "after\n");
    NodeFS.rmSync(at("deep/in/it/deleted from/gone"), { recursive: true });
    NodeFS.rmSync(at("without its new file/gone/new.txt"));
    write("committed in/a.txt", "after\n");
    git("committed in", "commit", "-am", "after");
    // The list of moves of the repository around the empty folder is newer as well.
    git(".", "commit", "--allow-empty", "-m", "after");

    // A program that the configuration in there names is not run by the look.
    write("new file/.git/info/attributes", "* filter=own\n");
    git("new file", "config", "filter.own.clean", `touch '${at("has run")}'; cat`);
    write("new file/a.txt", "after\n");

    // What a turn and a rewind do around a repository leaves its times alone.
    write("a.txt", "after\n");
    git(".", "stash", "--include-untracked");
    git(".", "stash", "pop");
    assert.isTrue(yield* driver.checkpoints.restoreCheckpoint(checkpoint));
    assert.isFalse(NodeFS.existsSync(at("a.txt")));
    const left = yield* findRepositoriesLeft({
      restored: [{ driver, cwd, excludePaths: ["excluded"], submodules: [at("put back")] }],
      scopes: [{ cwd }],
      named: [],
      since,
    });
    assert.isFalse(NodeFS.existsSync(at("has run")));
    assert.deepEqual(left, [
      "committed in",
      "deep/in/it/deleted from",
      "edited",
      "new file",
      "taken in",
      "without a commit",
      "without its new file",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("knows what every folder of the rewind got back, and says in which folder one is", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const parent = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "repositories-left-" }),
    );
    const at = (path: string) => NodePath.join(parent, path);
    const folders = ["shop", "shop/api", "web"];
    const clones = ["shop/vendor", "shop/api/vendor", "web/vendor", "web/named"];
    for (const folder of [...folders, ...clones]) {
      NodeFS.mkdirSync(at(folder), { recursive: true });
      NodeChildProcess.execFileSync("git", ["-C", at(folder), "init"], { stdio: "pipe" });
      NodeFS.writeFileSync(at(`${folder}/a.txt`), "after\n");
    }
    const registry = yield* VcsDriverRegistry.VcsDriverRegistry;
    const { driver } = yield* registry.resolve({ cwd: at("shop") });
    // The folder around it, which is back first, lists the one in it as well.
    const restored = folders.map((folder) => ({ driver, cwd: at(folder), submodules: [] }));
    const look = (scopes: Parameters<typeof findRepositoriesLeft>[0]["scopes"]) =>
      findRepositoriesLeft({ restored, scopes, named: [{ cwd: at("web/named") }], since: 1 });
    const scopes = [
      { cwd: at("shop") },
      { cwd: at("shop/api"), label: "api" },
      { cwd: at("web"), label: "website" },
    ];
    assert.deepEqual(yield* look(scopes), ["api/vendor", "shop/vendor", "website/vendor"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("takes ten seconds at most, however many folders the thread has", () =>
  Effect.gen(function* () {
    const { driver } = yield* (yield* VcsDriverRegistry.VcsDriverRegistry).resolve({
      cwd: process.cwd(),
    });
    const asked: Array<string> = [];
    const silent = {
      ...driver,
      execute: ({ cwd }: { readonly cwd: string }) => {
        asked.push(cwd);
        return Effect.never;
      },
    };
    const scopes = Array.from({ length: 9 }, (_, index) => ({ cwd: `/folder-${index}` }));
    const restored = scopes.map(({ cwd }) => ({ driver: silent, cwd, submodules: [] }));
    const look = yield* findRepositoriesLeft({ restored, scopes, named: [], since: 0 }).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.promise(() => expect.poll(() => asked.length).toBeGreaterThan(0));
    yield* TestClock.adjust("10 seconds");
    yield* Effect.promise(() => expect.poll(() => look.pollUnsafe() !== undefined).toBe(true));
    assert.deepEqual(yield* Fiber.join(look), []);
  }).pipe(Effect.provide(layer)),
);
