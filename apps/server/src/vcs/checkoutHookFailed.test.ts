import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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

const named = "git worktree add failed: the post-checkout hook exited with status 3.";

/** A repository whose post-checkout hook fails. */
const repository = Effect.gen(function* () {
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
  const hook = path.join(cwd, ".git", "hooks", "post-checkout");
  // Whole: `git hook run` reads a relative one from the new worktree.
  yield* git("config", "core.hooksPath", path.dirname(hook));
  yield* git("commit", "--allow-empty", "-m", "initial");
  yield* fs.makeDirectory(path.dirname(hook), { recursive: true });
  // Words that Git itself could have said must not be read as Git's.
  yield* fs.writeFileString(
    hook,
    "#!/bin/sh\necho \"fatal: 'x' already exists at https://example.test/?key=secret\" >&2\nexit 3\n",
  );
  yield* fs.chmod(hook, 0o755);
  return { path, tmp, cwd, driver, git };
});

it.effect("a failed post-checkout hook is named, its words are not; Git's own failure stays", () =>
  Effect.gen(function* () {
    const { path, tmp, cwd, driver, git } = yield* repository;
    const create = (refName: string) =>
      driver
        .createWorktree({ cwd, refName, newRefName: "work", path: path.join(tmp, "work") })
        .pipe(Effect.flip);

    const { message } = yield* create("main");
    assert.include(message, named);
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

it.live("says the same of a hook that is run apart from Git's own checkout", () =>
  Effect.gen(function* () {
    const { path, tmp, cwd, driver } = yield* repository;
    const options = { worktreesDirectory: path.join(tmp, "worktrees") };
    const launch = (newRefName: string) =>
      driver
        .createWorktree(
          { cwd, refName: "main", newRefName, path: null },
          { ...options, launchId: newRefName },
        )
        .pipe(Effect.flip);

    const first = yield* launch("retried");
    assert.include(first.message, named);
    // The retry runs the hook again in the worktree that is there.
    const retried = yield* launch("retried");
    assert.equal(retried.message, first.message);
    assert.equal(retried.exitCode, 3);

    // So does a worktree that was made while the message was typed.
    const ready = yield* Deferred.make<string>();
    const early = yield* driver
      .createWorktree(
        { cwd, refName: "main", path: null, ahead: true },
        {
          ...options,
          progress: { onWorktreeClaimed: (folder) => Deferred.succeed(ready, folder) },
        },
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(ready);
    const typed = yield* launch("typed");
    assert.equal(typed.message, first.message);
    // It ends by itself only when its worktree was taken.
    yield* Fiber.join(early);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
