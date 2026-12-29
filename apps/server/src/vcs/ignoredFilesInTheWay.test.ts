import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ignored-in-the-way-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A clean checkout of `main`, which ignores `mine*`, and a later commit that has `theirs`. */
const makeCheckout = Effect.fnUntraced(function* (
  theirs: string,
  drop: ReadonlyArray<string> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "in-the-way-" }));
  const git = (...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "ignored-in-the-way-test", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  const write = Effect.fnUntraced(function* (file: string, contents: string) {
    yield* fs.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
    yield* fs.writeFileString(path.join(cwd, file), contents);
  });
  yield* git("init", "-b", "main");
  yield* git("config", "user.email", "test@example.test");
  yield* git("config", "user.name", "Test");
  yield* write(".gitignore", "mine*\n");
  yield* write("folder/tracked.txt", "tracked\n");
  yield* write("file", "tracked\n");
  yield* git("add", ".");
  yield* git("commit", "-m", "base");
  const base = yield* git("rev-parse", "HEAD");
  for (const file of drop) yield* git("rm", "-r", file);
  yield* write(theirs, "THEIRS\n");
  yield* git("add", "--force", theirs);
  yield* git("commit", "-m", "theirs");
  const targetCommit = yield* git("rev-parse", "HEAD");
  yield* git("reset", "--hard", base);
  const refresh = driver.refreshCheckedOutBranch({ cwd, targetCommit });
  return { base, cwd, fs, git, path, refresh, targetCommit, write };
});

it.effect.each([
  { name: "a file", mine: "mine.env", theirs: "mine.env" },
  { name: "a file in an ignored folder", mine: "mine/key", theirs: "mine/key" },
  { name: "a folder where a file comes", mine: "mine/key", theirs: "mine" },
  { name: "a file where a folder comes", mine: "mine", theirs: "mine/key" },
  { name: "a file in a folder that goes", mine: "folder/mine", theirs: "folder", drop: ["folder"] },
])("a checkout does not move over an ignored file: $name", ({ mine, theirs, drop }) =>
  Effect.gen(function* () {
    const { base, cwd, fs, git, path, refresh, targetCommit, write } = yield* makeCheckout(
      theirs,
      drop,
    );
    yield* write(mine, "MINE\n");
    // The second time as well.
    for (let time = 0; time < 2; time++) {
      assert.deepEqual(yield* refresh, { headCommit: base, moved: false, onTarget: false });
      assert.equal(yield* fs.readFileString(path.join(cwd, mine)), "MINE\n");
      assert.equal(yield* git("status", "--porcelain"), "");
    }
    yield* fs.remove(path.join(cwd, mine));
    assert.isTrue((yield* refresh).moved);
    assert.equal(yield* git("rev-parse", "HEAD"), targetCommit);
    assert.equal(yield* fs.readFileString(path.join(cwd, theirs)), "THEIRS\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a checkout does not move over an ignored link", () =>
  Effect.gen(function* () {
    const { cwd, fs, path, refresh } = yield* makeCheckout("mine");
    yield* fs.symlink("nowhere", path.join(cwd, "mine"));
    assert.isFalse((yield* refresh).moved);
    assert.equal(yield* fs.readLink(path.join(cwd, "mine")), "nowhere");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a checkout does not move over a submodule that becomes a file", () =>
  Effect.gen(function* () {
    const { cwd, fs, git, path, write } = yield* makeCheckout("other");
    const driver = yield* GitVcsDriver.GitVcsDriver;
    yield* git("init", "sub");
    yield* write("sub/.gitignore", "mine*\n");
    yield* git("-C", "sub", "add", ".");
    yield* git("-C", "sub", "-c", "user.name=T", "-c", "user.email=t@e.test", "commit", "-m", "s");
    yield* git("add", "sub");
    yield* git("commit", "-m", "with a submodule");
    const blob = yield* git("rev-parse", "HEAD:file");
    yield* git("update-index", "--cacheinfo", `100644,${blob},sub`);
    const tree = yield* git("write-tree");
    const targetCommit = yield* git("commit-tree", tree, "-p", "HEAD", "-m", "theirs");
    yield* git("reset");
    yield* write("sub/mine", "MINE\n");
    assert.equal(yield* git("status", "--porcelain"), "");
    assert.isFalse((yield* driver.refreshCheckedOutBranch({ cwd, targetCommit })).moved);
    assert.equal(yield* fs.readFileString(path.join(cwd, "sub/mine")), "MINE\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a checkout does not move over an ignored file for a submodule that git hides", () =>
  Effect.gen(function* () {
    const { cwd, fs, git, path, write } = yield* makeCheckout("other");
    const driver = yield* GitVcsDriver.GitVcsDriver;
    yield* write(
      ".gitmodules",
      '[submodule "mine"]\n\tpath = mine\n\turl = ../x\n\tignore = all\n',
    );
    yield* git("add", ".");
    yield* git("commit", "-m", "with .gitmodules");
    const head = yield* git("rev-parse", "HEAD");
    yield* git("update-index", "--add", "--cacheinfo", `160000,${head},mine`);
    const tree = yield* git("write-tree");
    const targetCommit = yield* git("commit-tree", tree, "-p", "HEAD", "-m", "theirs");
    yield* git("reset");
    yield* write("mine", "MINE\n");
    assert.equal(yield* git("status", "--porcelain"), "");
    assert.isFalse((yield* driver.refreshCheckedOutBranch({ cwd, targetCommit })).moved);
    assert.equal(yield* fs.readFileString(path.join(cwd, "mine")), "MINE\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.each([
  { name: "a file becomes a folder", theirs: "file/inside", drop: ["file"] },
  { name: "a folder becomes a file", theirs: "folder", drop: ["folder"] },
  { name: "only the case changes", theirs: "FILE", drop: ["file"] },
])("a checkout without ignored files in the way still moves: $name", ({ theirs, drop }) =>
  Effect.gen(function* () {
    const { cwd, fs, path, refresh, write } = yield* makeCheckout(theirs, drop);
    yield* write("mine.env", "MINE\n");
    assert.isTrue((yield* refresh).moved);
    assert.equal(yield* fs.readFileString(path.join(cwd, theirs)), "THEIRS\n");
    assert.equal(yield* fs.readFileString(path.join(cwd, "mine.env")), "MINE\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
