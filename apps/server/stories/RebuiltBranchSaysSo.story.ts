import { assert, describe, it } from "@effect/vitest";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../src/config.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../src/orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../src/policy/ManagedPolicy.ts";
import * as ProjectEnrichmentService from "../src/project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../src/project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../src/project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../src/project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";
import * as LayoutCommandApprovals from "../src/workspace/LayoutCommandApprovals.ts";
import * as WorktreeRestore from "../src/workspace/restoreMissingWorktree.ts";
import * as TaskFolders from "../src/workspace/TaskFolders.ts";
import * as TaskFolderStore from "../src/workspace/TaskFolderStore.ts";
import * as WorkspacePaths from "../src/workspace/WorkspacePaths.ts";
import { layerRealGit } from "../testkit/ProviderTurnStartFixtures.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const layerProjectMetadata = ProjectEnrichmentService.layer.pipe(
  Layer.provide(RepositoryIdentityResolver.layer),
  Layer.provide(ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
);
/** The service that a sent message asks for its worktree, with real Git. */
const layerRestore = WorktreeRestore.layerThreadWorktreeRestore.pipe(
  Layer.provideMerge(RuntimeLayer.layerProjectService.pipe(Layer.provide(layerProjectMetadata))),
  Layer.provideMerge(
    TaskFolders.layer.pipe(
      Layer.provide(
        Layer.mergeAll(TaskFolderStore.layer, ProjectionStore.layer, LayoutCommandApprovals.layer),
      ),
      Layer.provide(ManagedPolicy.layerTest()),
    ),
  ),
  Layer.provideMerge(TaskFolderStore.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(layerRealGit),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const branch = "feature/merged";
const madeAgain = (folder: string) =>
  `Branch ${branch} was not found in ${folder}, so it was made again from feature/other.`;

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const { baseDir, worktreesDir } = serverConfig;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const repo = `${baseDir}/project`;
  const git = (cwd: string, ...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "test.rebuiltBranch", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  yield* fs.makeDirectory(repo);
  yield* git(repo, "init", "-b", "main");
  yield* git(repo, "config", "user.name", "Test");
  yield* git(repo, "config", "user.email", "test@example.test");
  yield* git(repo, "commit", "--allow-empty", "-m", "start");
  yield* git(repo, "branch", branch);
  yield* git(repo, "switch", "-c", "feature/other");
  yield* git(repo, "commit", "--allow-empty", "-m", "other");

  const projectId = ProjectId.make(repo);
  const at = "2026-03-24T00:00:00.000Z";
  yield* (yield* ProjectStore.ProjectStoreV2).apply({
    aggregateKind: "project",
    aggregateId: projectId,
    sequence: 1,
    occurredAt: at,
    eventId: EventId.make(`project:${projectId}`),
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Project",
      workspaceRoot: repo,
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });
  const worktreePath = `${worktreesDir}/project/merged`;
  const { restore } = yield* WorktreeRestore.ThreadWorktreeRestore;
  const thread = Thread.ref("rebuilt");
  /** A turn, after which the thread holds these notices. */
  const turn = (id: typeof thread, text: string, notices: ReadonlyArray<string>) => [
    Story.when(Thread.send(id, text)),
    ...Story.turnStarts(id, text),
    Story.projection(id, ({ turnItems }) =>
      assert.deepEqual(
        turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : [])),
        [...notices],
      ),
    ),
    Story.emit(Provider.turnCompleted(id)),
  ];
  return {
    fs,
    git,
    repo,
    projectId,
    worktreePath,
    thread,
    restore: restore({ id: thread, projectId, worktreePath, branch }),
    turn,
    create: (id: typeof thread) => Story.when(Thread.create(id, { branch, worktreePath })),
    story: Story.make({ name: "rebuilt-branch", serverConfig }),
  };
});

describe("Spec: a thread whose worktree is gone", () => {
  it.effect("says nothing when its branch is still there", () =>
    Effect.gen(function* () {
      const { git, repo, restore, story, create, thread, turn } = yield* fixture;
      yield* restore;
      assert.equal(yield* git(repo, "rev-parse", branch), yield* git(repo, "rev-parse", "main"));
      yield* story(create(thread), ...turn(thread, "one", []));
    }).pipe(Effect.scoped, Effect.provide(layerRestore)),
  );

  it.effect("says once from what its branch was made again, and to no other thread", () =>
    Effect.gen(function* () {
      const { git, repo, restore, story, create, thread, turn } = yield* fixture;
      const beside = Thread.ref("beside");
      yield* git(repo, "branch", "-D", branch);
      yield* restore;
      assert.equal(yield* git(repo, "rev-parse", branch), yield* git(repo, "rev-parse", "HEAD"));
      yield* story(
        create(beside),
        ...turn(beside, "other", []),
        create(thread),
        ...turn(thread, "one", [madeAgain("project")]),
        ...turn(thread, "two", [madeAgain("project")]),
      );
    }).pipe(Effect.scoped, Effect.provide(layerRestore)),
  );

  it.effect("says it too when the hook after the checkout fails", () =>
    Effect.gen(function* () {
      const { fs, git, repo, restore, story, create, thread, turn } = yield* fixture;
      yield* git(repo, "branch", "-D", branch);
      const hook = `${repo}/.git/hooks/post-checkout`;
      yield* fs.makeDirectory(`${repo}/.git/hooks`, { recursive: true });
      yield* fs.writeFileString(hook, "#!/bin/sh\nexit 1\n");
      yield* fs.chmod(hook, 0o755);
      yield* Effect.flip(restore);
      // The next message finds the checkout that stayed.
      yield* restore;
      yield* story(create(thread), ...turn(thread, "one", [madeAgain("project")]));
    }).pipe(Effect.scoped, Effect.provide(layerRestore)),
  );

  it.effect("names each repository of a folder of several", () =>
    Effect.gen(function* () {
      const { git, repo, projectId, worktreePath, restore, story, create, thread, turn } =
        yield* fixture;
      const { baseDir } = yield* ServerConfig.ServerConfig;
      yield* git(repo, "branch", "-D", branch);
      const repositories = ["api", "web"].map((name) => ({
        name,
        repositoryPath: `${baseDir}/${name}`,
        worktreePath: `${worktreePath}/${name}`,
      }));
      for (const { repositoryPath } of repositories)
        yield* git(baseDir, "clone", "--quiet", repo, repositoryPath);
      yield* (yield* TaskFolderStore.TaskFolderStore).put({
        root: worktreePath,
        projectId,
        projectRoot: baseDir,
        anchor: baseDir,
        projectPath: worktreePath,
        projectIsWorktree: false,
        repositories,
      });
      yield* restore;
      yield* story(
        create(thread),
        ...turn(thread, "one", [`${madeAgain("api")} ${madeAgain("web")}`]),
      );
    }).pipe(Effect.scoped, Effect.provide(layerRestore)),
  );
});
