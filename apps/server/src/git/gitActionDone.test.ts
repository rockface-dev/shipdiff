import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { GitActionProgressEvent, GitStackedAction } from "@t3tools/contracts/git";
import {
  decodeJsonReply,
  fromRunner,
} from "@t3tools/provider-core/server/textGenerationOperations";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { pullRequestServiceTestLayer } from "../../testkit/PullRequestFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitManager from "./GitManager.ts";

const layerTest = GitManager.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      // No forge is known, as for a Git server of one's own.
      Layer.effect(
        SourceControlProviderRegistry.SourceControlProviderRegistry,
        SourceControlProviderRegistry.makeWithProviders([]),
      ).pipe(Layer.provide(VcsDriverRegistry.layer), Layer.provide(TestSourceControlHost.layer())),
      Layer.succeed(
        TextGeneration.TextGeneration,
        fromRunner("test", (request) =>
          decodeJsonReply(request, "test", '{"title":"Title","body":"Body"}'),
        ),
      ),
      Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
        runForThread: () => Effect.succeed({ status: "no-script" as const }),
      }),
      ProviderRegistry.layerEmpty,
      pullRequestServiceTestLayer(),
      Layer.merge(ProjectionStore.layer, ProjectStore.layer).pipe(
        Layer.provide(SqlitePersistence.layerMemory),
      ),
    ),
  ),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "git-action-done-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A feature branch pushed to a bare remote, with one change that is not committed. */
const pushedBranch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const manager = yield* GitManager.GitManager;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "git-action-done-" });
  const [cwd, remote] = [path.join(root, "repo"), path.join(root, "remote.git")];
  const git = (folder: string, ...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "git-action-done-test", cwd: folder, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  yield* git(root, "init", "--bare", "--initial-branch=main", remote);
  yield* git(root, "init", "--initial-branch=main", cwd);
  yield* git(cwd, "config", "user.email", "test@example.test");
  yield* git(cwd, "config", "user.name", "Test");
  yield* git(cwd, "commit", "--allow-empty", "-m", "initial");
  yield* git(cwd, "remote", "add", "origin", remote);
  yield* git(cwd, "push", "-u", "origin", "main");
  yield* git(cwd, "switch", "-c", "feature");
  yield* git(cwd, "commit", "--allow-empty", "-m", "first");
  yield* git(cwd, "push", "-u", "origin", "feature");
  yield* fs.writeFileString(path.join(cwd, "work.txt"), "work\n");
  const fail = (action: GitStackedAction) =>
    Effect.gen(function* () {
      const events: GitActionProgressEvent[] = [];
      yield* manager
        .runStackedAction(
          { actionId: "action", cwd, action, commitMessage: "Work" },
          {
            actionId: "action",
            progressReporter: { publish: (event) => Effect.sync(() => void events.push(event)) },
          },
        )
        .pipe(Effect.flip);
      const last = events.at(-1);
      return last?.kind === "action_failed" ? { phase: last.phase, done: last.done } : null;
    });
  const onRemote = git(cwd, "ls-remote", "origin", "refs/heads/feature").pipe(
    Effect.map((line) => line.split("\t")[0]),
  );
  return { cwd, git, fail, onRemote };
});

it.effect("a push refused by a remote that moved on tells that the commit was made", () =>
  Effect.gen(function* () {
    const { cwd, git, fail, onRemote } = yield* pushedBranch;
    const mine = yield* git(cwd, "rev-parse", "HEAD");
    const theirs = yield* git(cwd, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "theirs");
    yield* git(cwd, "push", "origin", `${theirs}:refs/heads/feature`);
    // As if someone else had pushed: this repository has not heard of it.
    yield* git(cwd, "update-ref", "refs/remotes/origin/feature", mine);

    assert.deepEqual(yield* fail("commit_push"), { phase: "push", done: ["commit"] });
    assert.equal(yield* git(cwd, "log", "-1", "--format=%s"), "Work");
    assert.equal(yield* onRemote, theirs);

    // Pressed again there is nothing left to commit, so no step took effect.
    assert.deepEqual(yield* fail("commit_push"), { phase: "push", done: undefined });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a pull request that no known host can take tells that the push happened", () =>
  Effect.gen(function* () {
    const { cwd, git, fail, onRemote } = yield* pushedBranch;

    assert.deepEqual(yield* fail("commit_push_pr"), { phase: "pr", done: ["commit", "push"] });
    const head = yield* git(cwd, "rev-parse", "HEAD");
    assert.equal(yield* onRemote, head);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
