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
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "keep-ignored-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** `main` ignores `.env`; `tracks-env` has one committed. The person's own `.env` is on disk. */
const makeRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "keep-ignored-" }));
  const git = (...args: ReadonlyArray<string>) =>
    driver.execute({ operation: "keep-ignored-test", cwd, args });
  const envFile = path.join(cwd, ".env");
  yield* git("init", "-b", "main");
  yield* git("config", "user.email", "test@example.test");
  yield* git("config", "user.name", "Test");
  yield* fs.writeFileString(path.join(cwd, ".gitignore"), ".env\n");
  yield* git("add", ".gitignore");
  yield* git("commit", "-m", "ignore .env");
  yield* git("checkout", "-b", "tracks-env");
  yield* fs.writeFileString(envFile, "THEIRS\n");
  yield* git("add", "--force", ".env");
  yield* git("commit", "-m", "track .env");
  yield* git("checkout", "main");
  yield* fs.writeFileString(envFile, "MINE\n");
  return { cwd, driver, envFile, fs, git };
});

it.effect("a branch switch refuses to overwrite an ignored file and says what to do", () =>
  Effect.gen(function* () {
    const { cwd, driver, envFile, fs } = yield* makeRepository;
    const error = yield* driver.switchRef({ cwd, refName: "tracks-env" }).pipe(Effect.flip);
    assert.equal(
      error.detail,
      "Untracked files (ignored ones such as .env too) would be overwritten by switching branches. Commit, move, or delete them, then switch again.",
    );
    assert.equal(yield* fs.readFileString(envFile), "MINE\n");
    assert.equal(yield* driver.readCurrentBranch(cwd), "main");

    // Out of the way, the same switch works.
    yield* fs.remove(envFile);
    assert.equal((yield* driver.switchRef({ cwd, refName: "tracks-env" })).refName, "tracks-env");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
