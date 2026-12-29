import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { findEnvFilesToKeep } from "./restoreKeepsEnv.ts";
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
])("a restore keeps newer untracked env files, with rules in $rules in '$folder'", (test) =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace(test.folder);
    // No rule names .env.shared.
    const mine = [
      ".env",
      ".env.local",
      ".ENV.Prod",
      ".env.shared",
      "packages/api/.env",
      'packages/.env "ü"\t1',
    ];
    yield* at.write("file.txt", "before\n");
    yield* at.write(".env.example", "OLD\n");
    yield* at.git("add", ".");
    yield* at.git("commit", "-m", "initial");
    for (const file of [...mine, ".env.gone"]) yield* at.write(file, "OLD\n");
    yield* at.capture("1");

    yield* at.write("file.txt", "turn\n");
    yield* at.write(test.rules, ".env\n.env.local\n.ENV.Prod\n.env.gone\n.env ?*\n");
    for (const file of [...mine, ".env.example"]) yield* at.write(file, "NEW\n");
    yield* at.fs.remove(at.path(".env.gone"));

    yield* at.rewind("1");
    for (const file of mine) assert.equal(yield* at.read(file), "NEW\n");
    assert.equal(yield* at.read("file.txt"), "before\n");
    // What is not there comes back, and what is tracked goes back.
    assert.equal(yield* at.read(".env.gone"), "OLD\n");
    assert.equal(yield* at.read(".env.example"), "OLD\n");
    assert.equal(yield* at.git("ls-files"), ".env.example\nfile.txt\n");
    assert.equal(yield* at.git("diff", "--cached", "--name-only"), "");

    // With .gitignore gone the files are ordinary ones, which the next checkpoint holds.
    if (test.rules === ".gitignore") {
      yield* at.capture("2");
      assert.equal(yield* at.git("show", `${at.ref("2")}:./.env`), "NEW\n");
    }
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a second restore, past the turn that ignored them, keeps newer env files", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("");
    const mine = [".env", ".ENV.Prod", "packages/api/.env"];
    yield* at.write("file.txt", "0\n");
    yield* at.git("add", ".");
    yield* at.git("commit", "-m", "initial");
    yield* at.write("file.txt", "1\n");
    for (const file of [...mine, ".env.gone"]) yield* at.write(file, "OLD\n");
    yield* at.capture("1");
    yield* at.write("file.txt", "2\n");
    yield* at.capture("2");
    yield* at.write("file.txt", "3\n");
    yield* at.write(".gitignore", ".env*\n.ENV*\n");
    for (const file of [...mine, ".env.gone"]) yield* at.write(file, "NEW\n");

    yield* at.rewind("2");
    assert.isFalse(yield* at.fs.exists(at.path(".gitignore")));
    assert.equal(yield* at.read("file.txt"), "2\n");
    yield* at.fs.remove(at.path(".env.gone"));
    // Twice, since the same rewind can be asked again.
    for (const time of ["first", "second"]) {
      yield* at.rewind("1");
      for (const file of mine) assert.equal(yield* at.read(file), "NEW\n", `${time}: ${file}`);
      assert.equal(yield* at.read("file.txt"), "1\n");
      assert.equal(yield* at.read(".env.gone"), "OLD\n");
    }
    assert.isTrue(yield* at.restore("2"));
    for (const file of mine) assert.equal(yield* at.read(file), "NEW\n", file);
    assert.equal(yield* at.read("file.txt"), "2\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.each([
  { committed: "before", folder: "", older: false },
  { committed: "before", folder: "apps/web", older: true },
  // The first checkpoint has none, so tracked again it would be deleted.
  { committed: "after", folder: "", older: false },
])(
  "restores keep a .env taken out of Git, committed $committed the first checkpoint, older: $older",
  ({ committed, folder, older }) =>
    Effect.gen(function* () {
      const at = yield* makeWorkspace(folder);
      // Later than every file written here, so that the restore takes them for untouched.
      if (older) yield* TestClock.setTime(2_000_000_000_000);
      const mine = [".env", "packages/api/.env"];
      const commitMine = Effect.gen(function* () {
        for (const file of mine) yield* at.write(file, "PLACEHOLDER\n");
        yield* at.git("add", ...mine);
        yield* at.git("commit", "-m", "env");
      });
      yield* at.write("other.txt", "0\n");
      yield* at.write("file.txt", "0\n");
      yield* at.git("add", ".");
      yield* at.git("commit", "-m", "initial");
      if (committed === "before") yield* commitMine;
      yield* at.write("file.txt", "1\n");
      yield* at.capture("1");
      if (committed === "after") yield* commitMine;
      yield* at.write("file.txt", "2\n");
      yield* at.capture("2");
      yield* at.write("file.txt", "3\n");
      yield* at.git("rm", "-q", "--cached", "other.txt", ...mine);
      yield* at.write(".gitignore", ".env\n");
      for (const file of mine) yield* at.write(file, "KEY\n");
      for (const turn of ["2", "1", "1"]) {
        yield* at.rewind(turn);
        for (const file of mine) assert.equal(yield* at.read(file), "KEY\n", `${turn}: ${file}`);
        assert.equal(yield* at.read("file.txt"), `${turn}\n`);
        // Anything else is as HEAD has it.
        assert.equal(yield* at.git("ls-files"), "file.txt\nother.txt\n");
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.each([true, false])(
  "a restore puts a .env back where a folder took its place, unless ignored: %s",
  (ignored) =>
    Effect.gen(function* () {
      const at = yield* makeWorkspace("");
      yield* at.write("file.txt", "before\n");
      yield* at.write(".env", "OLD\n");
      yield* at.capture("1");
      yield* at.fs.remove(at.path(".env"));
      yield* at.write(".env/pyvenv.cfg", "turn\n");
      if (ignored) yield* at.write(".gitignore", ".env\n");
      yield* at.rewind("1");
      if (ignored) assert.equal(yield* at.read(".env/pyvenv.cfg"), "turn\n");
      else assert.equal(yield* at.read(".env"), "OLD\n");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a tracked name that was cut off does not count as another file's", () =>
  Effect.gen(function* () {
    const { kept } = yield* findEnvFilesToKeep({
      cwd: "/workspace",
      checkpointRef: "refs/t3/checkpoints/cut",
      checkpointCommit: "cut",
      untracked: [".env.a", ".env.secret"],
      streamDiff: () => Effect.void,
      fileSystem: { lstat: () => Effect.succeed({ type: "File" } as FileSystem.File.Info) },
      ignoreCase: false,
      // Of ".env.a" and ".env.secret.sample".
      listTracked: () => Effect.succeed(".env.a\0.env.secret"),
      filterIgnoredPaths: (_, paths) => Effect.succeed(paths),
    });
    assert.deepEqual([...kept.keys()], [".env.secret"]);
  }),
);

it.effect("a restore takes back a tracked .env where the checkpoint has a folder", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("");
    yield* at.write("file.txt", "before\n");
    yield* at.write(".env/key", "OLD\n");
    yield* at.capture("1");
    yield* at.fs.remove(at.path(".env"), { recursive: true });
    yield* at.write(".env", "turn\n");
    yield* at.git("add", ".env");
    yield* at.rewind("1");
    assert.equal(yield* at.read(".env/key"), "OLD\n");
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

it.effect("an env file that the turn took out of Git leaves nothing but texts in the index", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("");
    const mine = ["config/.env", "config/deep/.env/key"];
    yield* at.write(".gitignore", ".env\n*.log\n");
    for (const file of mine) yield* at.write(file, "OLD\n");
    yield* at.git("add", "-f", ".gitignore", ...mine);
    yield* at.git("commit", "-m", "initial");
    yield* at.write("config/my.log", "MINE\n");
    yield* at.capture("1");
    yield* at.git("rm", "--cached", "--", ...mine);
    for (const file of mine) yield* at.write(file, "MINE\n");
    // Still there when the restore looks for what the turn's rules show.
    yield* at.write("config/.gitignore", "!.env\n!*.log\n");
    const check = Effect.gen(function* () {
      for (const file of [...mine, "config/my.log"])
        assert.equal(yield* at.read(file), "MINE\n", file);
      for (const entry of (yield* at.git("ls-files", "-s")).trim().split("\n")) {
        const type = yield* at.git("cat-file", "-t", entry.split(" ")[1]!);
        assert.equal(type, "blob\n", entry);
      }
    });
    yield* at.rewind("1");
    yield* check;
    assert.equal(yield* at.git("ls-files"), ".gitignore\n");
    assert.isFalse(yield* at.fs.exists(at.path("config/.gitignore")));
    // Also when that rewind failed and is put back.
    assert.isTrue(yield* at.restore("pre-rewind"));
    yield* check;
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
