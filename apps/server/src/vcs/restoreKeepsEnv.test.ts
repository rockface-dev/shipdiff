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
