import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layerTest = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "restore-keeps-env-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect.each([
  "added",
  "added in a new file",
  "dropped",
  "dropped and staged",
  "overruled in a new file",
] as const)("a restore keeps ignored .env files when the turn's rule for them was %s", (rule) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "restore-keeps-env-" });
    const driver = yield* GitVcsDriver.makeVcsDriverShape();
    const git = (...args: ReadonlyArray<string>) =>
      driver.execute({ operation: "restore-keeps-env-test", cwd, args });
    const write = Effect.fnUntraced(function* (file: string, contents: string) {
      yield* fs.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
      yield* fs.writeFileString(path.join(cwd, file), contents);
    });
    yield* git("init");
    yield* git("config", "user.email", "test@example.test");
    yield* git("config", "user.name", "Test");
    yield* write("file.txt", "before\n");
    const added = rule.startsWith("added");
    const withRule = "node_modules/\n.env\nbuild/\nsecrets/\n";
    const withoutRule = "node_modules/\n";
    if (rule !== "added in a new file") {
      yield* write(".gitignore", added ? withoutRule : withRule);
    }
    yield* git("add", ".");
    yield* git("commit", "-m", "initial");
    const mine = [".env", "packages/api/.env", "secrets/.env"];
    const writeMine = Effect.forEach(mine, (file) => write(file, `MINE ${file}\n`));
    if (!added) yield* writeMine;
    const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/restore-keeps-env");
    yield* driver.checkpoints.captureCheckpoint({ cwd, checkpointRef });

    yield* write("file.txt", "turn\n");
    if (rule === "overruled in a new file") yield* write("packages/api/.gitignore", "!.env\n");
    else yield* write(".gitignore", added ? withRule : withoutRule);
    yield* write("build/output.js", "turn\n");
    yield* write("made/index.js", "turn\n");
    if (added) yield* writeMine;
    if (rule === "dropped and staged") yield* git("add", "-A");

    assert.isTrue(yield* driver.checkpoints.restoreCheckpoint({ cwd, checkpointRef }));
    for (const file of mine) {
      assert.equal(yield* fs.readFileString(path.join(cwd, file)), `MINE ${file}\n`);
    }
    // What the turn made goes as before.
    assert.equal(yield* fs.readFileString(path.join(cwd, "file.txt")), "before\n");
    if (added) assert.isFalse(yield* fs.exists(path.join(cwd, "build")));
    assert.isFalse(yield* fs.exists(path.join(cwd, "made")));

    // Stepping back once more, now with no rule left that hides them, by the app's shorter way.
    yield* write("later.txt", "turn\n");
    const currentCheckpointRef = CheckpointRef.make(`${checkpointRef}-now`);
    yield* driver.checkpoints.captureCheckpoint({ cwd, checkpointRef: currentCheckpointRef });
    const prepared = yield* driver.checkpoints.prepareRestore!({ cwd, checkpointRef });
    assert.isDefined(prepared);
    assert.isTrue(
      yield* driver.checkpoints.restoreCheckpoint({
        cwd,
        checkpointRef,
        currentCheckpointRef,
        prepared,
      }),
    );
    for (const file of mine) {
      assert.equal(yield* fs.readFileString(path.join(cwd, file)), `MINE ${file}\n`);
    }
    assert.isFalse(yield* fs.exists(path.join(cwd, "later.txt")));
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

// A repository with a workspace folder in it, and short names for what these tests do there.
const makeWorkspace = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const top = yield* fs.makeTempDirectoryScoped({ prefix: "restore-keeps-env-" });
  const cwd = path.join(top, folder);
  yield* fs.makeDirectory(cwd, { recursive: true });
  const { checkpoints, execute } = yield* GitVcsDriver.makeVcsDriverShape();
  const git = (...args: ReadonlyArray<string>) =>
    execute({ operation: "restore-keeps-env-test", cwd, args }).pipe(
      Effect.map(({ stdout }) => stdout),
    );
  yield* git("init");
  yield* git("config", "user.email", "test@example.test");
  yield* git("config", "user.name", "Test");
  const ref = (name: string) => CheckpointRef.make(`refs/t3/checkpoints/restore-keeps-env/${name}`);
  return {
    fs,
    path: (file: string) => path.join(cwd, file),
    git,
    ref,
    read: (file: string) => fs.readFileString(path.join(cwd, file)),
    write: Effect.fnUntraced(function* (file: string, contents: string) {
      yield* fs.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
      yield* fs.writeFileString(path.join(cwd, file), contents);
    }),
    capture: (name: string) =>
      checkpoints.captureCheckpoint({ cwd, checkpointRef: ref(name), anySize: true }),
    /** As the app rewinds: a snapshot of what is there now, then the restore. */
    rewind: Effect.fnUntraced(function* (name: string) {
      const input = { cwd, checkpointRef: ref(name) };
      const currentCheckpointRef = ref("pre-rewind");
      yield* checkpoints.captureCheckpoint({ cwd, checkpointRef: currentCheckpointRef });
      const prepared = yield* checkpoints.prepareRestore!(input);
      assert.isDefined(prepared);
      assert.isTrue(
        yield* checkpoints.restoreCheckpoint({ ...input, currentCheckpointRef, prepared }),
      );
    }),
    /** As the app puts a failed rewind back. */
    restore: (name: string) => checkpoints.restoreCheckpoint({ cwd, checkpointRef: ref(name) }),
  };
});

it.effect.each([
  { rules: ".gitignore", folder: "" },
  { rules: ".gitignore", folder: "apps/web" },
  // No ignore file changes, so only the env files keep the app from its shorter way.
  { rules: ".git/info/exclude", folder: "" },
])("a restore keeps the newer text of env files ignored since, by $rules in '$folder'", (test) =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace(test.folder);
    const mine = [".env", ".env.local", ".ENV.Prod", "packages/api/.env", 'packages/.env "ü"\t1'];
    yield* at.write("file.txt", "before\n");
    yield* at.git("add", ".");
    yield* at.git("commit", "-m", "initial");
    for (const file of [...mine, ".env.gone", ".env.shared"]) yield* at.write(file, "OLD\n");
    yield* at.capture("1");

    yield* at.write("file.txt", "turn\n");
    yield* at.write(test.rules, ".env\n.env.local\n.ENV.Prod\n.env.gone\n.env ?*\n");
    for (const file of [...mine, ".env.shared"]) yield* at.write(file, "NEW\n");
    yield* at.fs.remove(at.path(".env.gone"));

    yield* at.rewind("1");
    for (const file of mine) assert.equal(yield* at.read(file), "NEW\n");
    assert.equal(yield* at.read("file.txt"), "before\n");
    // What is not there comes back, and what a checkpoint can hold goes back.
    assert.equal(yield* at.read(".env.gone"), "OLD\n");
    assert.equal(yield* at.read(".env.shared"), "OLD\n");
    assert.equal(yield* at.git("ls-files"), "file.txt\n");
    assert.equal(yield* at.git("diff", "--cached", "--name-only"), "");

    // With .gitignore gone the files are ordinary ones, which the next checkpoint holds.
    if (test.rules === ".gitignore") {
      yield* at.capture("2");
      assert.equal(yield* at.git("show", `${at.ref("2")}:./.env`), "NEW\n");
    }
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a restore keeps an ignored .env that is all the checkpoint has", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("");
    yield* at.write(".env", "OLD\n");
    yield* at.capture("1");
    yield* at.write(".gitignore", ".env\n");
    yield* at.write(".env", "NEW\n");
    yield* at.rewind("1");
    assert.equal(yield* at.read(".env"), "NEW\n");
    assert.isFalse(yield* at.fs.exists(at.path(".gitignore")));
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a restore keeps an ignored .env that was a folder, or is a link now", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("");
    yield* at.write("file.txt", "before\n");
    yield* at.write(".env/key", "OLD\n");
    yield* at.write("linked/.env", "OLD\n");
    yield* at.capture("1");
    yield* at.write(".gitignore", ".env\n");
    yield* at.fs.remove(at.path(".env"), { recursive: true });
    yield* at.write(".env", "NEW\n");
    yield* at.write(".git/elsewhere", "NEW\n");
    yield* at.fs.remove(at.path("linked/.env"));
    yield* at.fs.symlink(at.path(".git/elsewhere"), at.path("linked/.env"));
    yield* at.rewind("1");
    assert.equal(yield* at.read(".env"), "NEW\n");
    assert.equal(yield* at.fs.readLink(at.path("linked/.env")), at.path(".git/elsewhere"));
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("putting a failed rewind back brings the .env that the rewind wrote over", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("");
    yield* at.write(".gitignore", ".env\n");
    yield* at.write(".env", "OLD\n");
    yield* at.git("add", ".gitignore");
    yield* at.git("commit", "-m", "initial");
    // Staged by force, so checkpoints hold it although it is ignored.
    yield* at.git("add", "-f", ".env");
    yield* at.capture("1");
    yield* at.write(".env", "NEW\n");
    yield* at.rewind("1");
    assert.equal(yield* at.read(".env"), "OLD\n");
    assert.isTrue(yield* at.restore("pre-rewind"));
    assert.equal(yield* at.read(".env"), "NEW\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
