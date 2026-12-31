import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type WorktreeKeepWhen } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeThread } from "../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as PendingSettleScripts from "./orchestration-v2/PendingSettleScripts.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "./orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import { ServerActivation } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "cleanup-keeps-env-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** The worktree of a thread that was deleted, and a sweep over it by the rule for those. */
const withDeletedThread = Effect.fnUntraced(function* (worktreeKeepWhen: WorktreeKeepWhen) {
  const fs = yield* FileSystem.FileSystem;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const command = (cwd: string, ...args: ReadonlyArray<string>) =>
    git.execute({ operation: "cleanup-keeps-env-test", cwd, args });
  const repo = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "keeps-env-" }));
  yield* command(repo, "init", "-b", "main");
  yield* command(repo, "config", "user.email", "test@example.test");
  yield* command(repo, "config", "user.name", "Test");
  yield* fs.writeFileString(`${repo}/.gitignore`, ".env\ndist/\nnode_modules/\nsecrets/\n");
  yield* fs.writeFileString(`${repo}/.env.example`, "KEY=\n");
  yield* command(repo, "add", ".");
  yield* command(repo, "commit", "-m", "initial");
  yield* fs.makeDirectory(worktreesDir, { recursive: true });
  const worktree = `${yield* fs.realPath(worktreesDir)}/feature`;
  yield* command(repo, "worktree", "add", "-b", "feature", worktree);

  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make("deleted-thread"), now, {
    projectId: ProjectId.make("project"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    branch: "feature",
    worktreePath: worktree,
    deletedAt: now,
  });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    storageCleanup: {
      ...DEFAULT_SERVER_SETTINGS.storageCleanup,
      worktreeOnDelete: true,
      worktreeKeepWhen,
    },
  };
  const project = { id: thread.projectId, workspaceRoot: repo };
  const noThreads = Effect.succeed({ threads: [], archivedThreads: [] });
  const rows = (strings: TemplateStringsArray) => {
    const query = strings.join("");
    return Effect.succeed(
      query.includes("SELECT t.payload_json, p.workspace_root")
        ? [{ payload_json: JSON.stringify(thread), workspaceRoot: repo }]
        : query.includes('AS "worktreePath"') && !query.includes("retained_checkpoint_threads")
          ? [{ worktreePath: worktree }]
          : [],
    );
  };
  const context = yield* Layer.build(StorageCleanup.layer).pipe(
    Effect.provideService(Settings.ServerSettingsService, {
      getSettings: Effect.succeed(settings),
      subscribeChanges: Effect.succeed(Stream.empty),
    } as unknown as Settings.ServerSettingsService["Service"]),
    Effect.provideService(ProjectStore.ProjectStoreV2, {
      list: () => Effect.succeed([project]),
      listShells: () => Effect.succeed([project]),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Effect.provideService(ProjectionStore.ProjectionStoreV2, {
      getShellSnapshot: () => noThreads,
      getThreadWorktreePaths: () => Effect.succeed([]),
      getThreadShell: () => Effect.succeed(null),
      findThread: () => Effect.succeed(null),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
    Effect.provideService(ThreadManagement.ThreadManagementService, {
      getShellSnapshot: () => noThreads,
    } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    Effect.provideService(GitWorkflowService.GitWorkflowService, {
      currentBranch: () => Effect.succeed("feature"),
    } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
    Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
      isLive: () => Effect.succeed(false),
    } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
    Effect.provideService(EventSink.EventSinkV2, {
      write: () => Effect.succeed([]),
    } as unknown as EventSink.EventSinkV2["Service"]),
    Effect.provideService(Orchestrator.OrchestratorV2, {
      streamReactorEvents: () => Stream.empty,
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
    Effect.provideService(GitManager.GitManager, {
      invalidateStatus: () => Effect.void,
    } as unknown as GitManager.GitManager["Service"]),
    Effect.provideService(TerminalManager.TerminalManager, {
      listMetadata: Effect.succeed([]),
    } as unknown as TerminalManager.TerminalManager["Service"]),
    Effect.provideService(PendingSettleScripts.PendingSettleScripts, {
      has: () => false,
    } as unknown as PendingSettleScripts.PendingSettleScripts["Service"]),
    Effect.provideService(TaskFolders.TaskFolders, {
      find: () => Effect.succeed(null),
    } as unknown as TaskFolders.TaskFolders["Service"]),
    Effect.provideService(SqlClient.SqlClient, rows as unknown as SqlClient.SqlClient),
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provideServiceEffect(
      ThreadCommandExecutor.ThreadCommandExecutor,
      ThreadCommandExecutor.make,
    ),
    Effect.provide(IdAllocator.layer),
  );
  const cleanup = Context.get(context, StorageCleanup.StorageCleanup);
  const put = (root: string, file: string, text: string) =>
    fs
      .makeDirectory(`${root}/${file}`.replace(/\/[^/]*$/, ""), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(`${root}/${file}`, text)));
  return {
    fs,
    repo,
    worktree,
    put,
    sweep: Effect.gen(function* () {
      const { entries } = yield* cleanup.runNow;
      const [entry] = entries.filter(({ kind }) => kind === "worktree");
      assert.equal(yield* fs.exists(worktree), entry?.outcome !== "removed");
      return `${entry?.outcome}: ${entry?.reason}`;
    }),
  };
});

const removed = "removed: Thread was deleted";

describe("the worktree of a deleted thread", () => {
  it.live.each([
    { name: "an .env that the project has not", files: { ".env": "KEY=1\n" }, kept: ".env" },
    {
      name: "an .env that differs from the project's",
      files: { ".env": "KEY=1\n" },
      project: "KEY=2\n",
      kept: ".env",
    },
    {
      name: "one in an ignored folder",
      files: { "secrets/.env.local": "KEY=1\n" },
      kept: "secrets/.env.local",
    },
    { name: "the project's .env", files: { ".env": "KEY=1\n" }, project: "KEY=1\n" },
    { name: "only build output", files: { "dist/app.js": "built\n" } },
    { name: "one that a package brought", files: { "node_modules/a/.env": "KEY=1\n" } },
  ])("stays only for an env file of its own: $name", ({ files, project, kept }) =>
    Effect.gen(function* () {
      const { repo, worktree, fs, put, sweep } = yield* withDeletedThread("uncommitted-changes");
      if (project !== undefined) yield* put(repo, ".env", project);
      for (const [file, text] of Object.entries(files)) yield* put(worktree, file, text);
      if (kept === undefined) return assert.equal(yield* sweep, removed);
      for (const _ of ["once", "twice"]) assert.include(yield* sweep, `ignored files (${kept})`);
      assert.equal(yield* fs.readFileString(`${worktree}/${kept}`), "KEY=1\n");
      // Whoever has saved it elsewhere gets the space back.
      yield* fs.remove(`${worktree}/${kept}`);
      assert.equal(yield* sweep, removed);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("goes with its .env by the rule that says so", () =>
    Effect.gen(function* () {
      const { worktree, put, sweep } = yield* withDeletedThread("tracked-changes");
      yield* put(worktree, ".env", "KEY=1\n");
      assert.equal(yield* sweep, removed);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("stays with thousands of ignored files around its .env", () =>
    Effect.gen(function* () {
      const { fs, worktree, put, sweep } = yield* withDeletedThread("uncommitted-changes");
      yield* put(worktree, "dist/0.js", "");
      yield* Effect.forEach(
        Array.from({ length: 8_000 }, (_, index) => `dist/${index}.js`),
        (file) => put(worktree, file, ""),
        { concurrency: 32, discard: true },
      );
      yield* put(worktree, "dist/.env", "KEY=1\n");
      const before = yield* Clock.currentTimeMillis;
      assert.include(yield* sweep, "ignored files (dist/.env)");
      // What cleanup trims in a worktree that stays is not this.
      assert.isTrue(yield* fs.exists(`${worktree}/dist/.env`));
      yield* Effect.logInfo(`8000 ignored: ${(yield* Clock.currentTimeMillis) - before} ms`);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
