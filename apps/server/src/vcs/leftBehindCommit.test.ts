import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "left-behind-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** On no branch, one commit after `main`. */
const makeRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "left-behind-" }));
  const git = (...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "left-behind-test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  yield* git("init", "-b", "main");
  yield* git("config", "user.email", "test@example.test");
  yield* git("config", "user.name", "Test");
  yield* git("commit", "--allow-empty", "-m", "first");
  yield* git("checkout", "--detach");
  yield* git("commit", "--allow-empty", "-m", "on no branch");
  return { cwd, driver, git, commit: yield* git("rev-parse", "HEAD") };
});

it.effect("a switch refuses to leave a commit on no branch, until a branch has it", () =>
  Effect.gen(function* () {
    const { cwd, driver, git, commit } = yield* makeRepository;
    // The program's own checkpoint keeps the commit from deletion, but nobody finds it there.
    yield* git("update-ref", "refs/t3/orchestration-v2/checkpoints/one", commit);
    const error = yield* driver.switchRef({ cwd, refName: "main" }).pipe(Effect.flip);
    assert.equal(
      error.detail,
      `Commit ${yield* git("rev-parse", "--short", "HEAD")} in ${cwd} is on no branch, and switching would leave it behind. Create a new branch there to keep it, or finish the rebase if one is in progress, then switch again.`,
    );
    assert.equal(yield* git("rev-parse", "HEAD"), commit);

    // What the message says to do, as the branch picker does it.
    yield* driver.createRef({ cwd, refName: "kept", switchRef: true });
    assert.equal(yield* driver.readCurrentBranch(cwd), "kept");
    assert.equal((yield* driver.switchRef({ cwd, refName: "main" })).refName, "main");
    assert.equal(yield* git("rev-parse", "kept"), commit);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a switch says nothing when a branch, a tag or a remote has the commit", () =>
  Effect.gen(function* () {
    const { cwd, driver, git, commit } = yield* makeRepository;
    const fs = yield* FileSystem.FileSystem;
    for (const ref of ["refs/heads/other", "refs/tags/seen", "refs/remotes/origin/topic"]) {
      yield* git("update-ref", ref, commit);
      assert.equal((yield* driver.switchRef({ cwd, refName: "main" })).refName, "main", ref);
      yield* git("checkout", "--detach", commit);
      yield* git("update-ref", "-d", ref);
    }
    // An old commit that was only looked at, beside a file that has HEAD's name.
    yield* fs.writeFileString(`${cwd}/HEAD`, "");
    yield* git("checkout", "--detach", "main");
    assert.equal((yield* driver.switchRef({ cwd, refName: "main" })).refName, "main");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
