import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "failed-checkout-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("a failed post-checkout hook is named, its words are not; Git's own failure stays", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "failed-checkout-" });
    const cwd = path.join(tmp, "repo");
    yield* fs.makeDirectory(cwd);
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const git = (...args: ReadonlyArray<string>) =>
      driver.execute({ operation: "checkout-hook-failed-test", cwd, args });
    yield* git("init", "-b", "main");
    yield* git("config", "user.email", "test@example.test");
    yield* git("config", "user.name", "Test");
    yield* git("config", "core.hooksPath", ".git/hooks");
    yield* git("commit", "--allow-empty", "-m", "initial");
    const hook = path.join(cwd, ".git", "hooks", "post-checkout");
    yield* fs.makeDirectory(path.dirname(hook), { recursive: true });
    // Words that Git itself could have said must not be read as Git's.
    yield* fs.writeFileString(
      hook,
      "#!/bin/sh\necho \"fatal: 'x' already exists at https://example.test/?key=secret\" >&2\nexit 3\n",
    );
    yield* fs.chmod(hook, 0o755);
    const create = (refName: string) =>
      driver
        .createWorktree({ cwd, refName, newRefName: "work", path: path.join(tmp, "work") })
        .pipe(Effect.flip);

    const { message } = yield* create("main");
    assert.include(
      message,
      "git worktree add failed: the post-checkout hook exited with status 3.",
    );
    assert.notInclude(message, "secret");
    assert.notInclude(message, "already_exists");

    // The folder is there now, so Git stops before any hook runs.
    yield* git("branch", "-f", "other");
    const own = yield* driver
      .createWorktree({ cwd, refName: "other", path: path.join(tmp, "work") })
      .pipe(Effect.flip);
    assert.include(own.message, "git worktree add failed");
    assert.notInclude(own.message, "hook");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
