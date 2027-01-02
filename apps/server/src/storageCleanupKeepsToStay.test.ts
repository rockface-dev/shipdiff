import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { WorktreeCleanupRules } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { makeRollbackAdapter } from "../testkit/CheckpointFixtures.ts";
import {
  makeThread,
  TEST_MODEL_SELECTION as modelSelection,
  TEST_PROVIDER_DRIVER as driver,
  TEST_PROVIDER_INSTANCE_ID as instanceId,
  threadCreatedEvent,
} from "../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as EffectWorker from "./orchestration-v2/EffectWorker.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as PendingSettleScripts from "./orchestration-v2/PendingSettleScripts.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimeLayer from "./orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import { ServerActivation } from "./serverActivation.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

/** What stays when the server stops: its disk and its database. */
const layerMachine = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "worktree-to-stay-" })),
  Layer.provideMerge(
    Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, SqlitePersistence.layerMemory),
  ),
);

const unresolved = {
  repositoryIdentity: null,
  faviconPath: null,
  repositoryIdentityResolved: false,
};
const layerProjects = RuntimeLayer.layerProjectService.pipe(
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () => Effect.succeed(unresolved),
      request: () => Effect.void,
      readRepositoryIdentity: () => Effect.succeed(null),
      getAvailable: () => Effect.succeed(unresolved),
      invalidate: () => Effect.void,
      refreshRepositoryIdentity: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(
    Layer.succeed(WorkspacePaths.WorkspacePaths, {
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
      resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
        Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
    }),
  ),
);

interface Rule {
  readonly worktreeOnDelete: boolean;
  /** Set for the project itself, and then the machine's is the other way round. */
  readonly ofProject?: boolean;
}
const ON: Rule = { worktreeOnDelete: true };
const OFF: Rule = { worktreeOnDelete: false };

const home = ProjectId.make("home");
const settingsWith = ({ worktreeOnDelete, ofProject = false }: Rule) => {
  const rules = (onDelete: boolean): WorktreeCleanupRules => ({
    worktreeKeepWhen: "tracked-changes",
    worktreeAfterDays: null,
    worktreeSettledAfterDays: null,
    worktreeOnMerge: false,
    worktreeOnDelete: onDelete,
    worktreeUnchanged: false,
  });
  return {
    providerInstances: { [instanceId]: { driver, enabled: true } },
    storageCleanup: rules(ofProject ? !worktreeOnDelete : worktreeOnDelete),
    ...(ofProject
      ? {
          projectSettingsOverrides: {
            [home]: {
              worktreeCleanup: { mode: "custom" as const, rules: rules(worktreeOnDelete) },
            },
          },
        }
      : {}),
  };
};

/** One run of the server on this machine, from its start to its stop. */
const server = (rule: Rule) => {
  const settings = settingsWith(rule);
  const layerSettings = ServerSettings.layerTest(settings);
  return Layer.unwrap(
    Effect.map(SqlClient.SqlClient, (sql) =>
      Layer.mergeAll(
        ProviderReplayHarness.layerWithRegistry(
          { name: "worktree-to-stay" },
          ProviderAdapterRegistry.layerFromAdapters([makeRollbackAdapter({ instanceId, driver })]),
          {
            databaseLayer: Layer.succeed(SqlClient.SqlClient, sql),
            runEffectWorker: false,
            settings,
          },
        ),
        layerProjects.pipe(Layer.provide(layerSettings)),
        layerSettings,
        ProjectStore.layer,
        IdAllocator.layer,
      ),
    ),
  );
};
const during =
  (rule: Rule) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    work.pipe(Effect.provide(server(rule), { local: true }));

/** The server's own clean-up. Only what the threads here never use is a stub. */
const sweep = Effect.gen(function* () {
  const context = yield* Layer.build(StorageCleanup.layer).pipe(
    Effect.provideService(GitWorkflowService.GitWorkflowService, {
      currentBranch: () => Effect.succeed(null),
    } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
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
      // A folder with a checkout of each of several repositories.
      find: (target: string) => {
        const root = /^.*-several(?=\/)/.exec(target)?.[0];
        return Effect.succeed(root === undefined ? null : { root, repositories: [] });
      },
    } as unknown as TaskFolders.TaskFolders["Service"]),
    Effect.provideService(ServerActivation, Effect.never),
  );
  const { entries } = yield* Context.get(context, StorageCleanup.StorageCleanup).runNow;
  return entries.flatMap(({ threadId, outcome, reason }) =>
    // That is a thread nobody deleted.
    reason === "No rules apply" ? [] : [`${threadId} ${outcome}: ${reason}`],
  );
}).pipe(Effect.scoped);

const makeRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;
  const repo = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "to-stay-" }));
  const command = (cwd: string, ...args: ReadonlyArray<string>) =>
    git.execute({ operation: "worktree-to-stay-test", cwd, args });
  yield* command(repo, "init", "-b", "main");
  yield* command(repo, "config", "user.email", "test@example.test");
  yield* command(repo, "config", "user.name", "Test");
  yield* command(repo, "commit", "--allow-empty", "-m", "initial");
  yield* fs.makeDirectory(worktreesDir, { recursive: true });
  const root = yield* fs.realPath(worktreesDir);
  return {
    fs,
    repo,
    addWorktree: Effect.fnUntraced(function* (branch: string) {
      const at = `${root}/${branch}`;
      yield* command(repo, "worktree", "add", "-b", branch, at);
      yield* fs.writeFileString(`${at}/notes.txt`, `${branch}\n`);
      return at;
    }),
  };
});

const createProject = (projectId: ProjectId, workspaceRoot: string) =>
  ProjectService.ProjectService.use((projects) =>
    projects.create({
      commandId: CommandId.make(`create:${projectId}`),
      projectId,
      title: projectId,
      workspaceRoot,
    }),
  );
const createThread = (
  name: string,
  branch: string | null,
  worktreePath: string,
  projectId = home,
) => {
  const threadId = ThreadId.make(name);
  return Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId,
      title: name,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch,
      worktreePath,
      createdBy: "user",
      creationSource: "web",
    }),
  ).pipe(Effect.as(threadId));
};
/** Until the server has done all that a deletion asks for, or the sweep would wait for that. */
const afterwards = <A, E, R>(deletion: Effect.Effect<A, E, R>) =>
  deletion.pipe(
    Effect.andThen(EffectWorker.OrchestrationEffectWorkerV2.use((worker) => worker.drain())),
    // A later deletion has a later time.
    Effect.andThen(TestClock.adjust("1 minute")),
  );
const deleteThread = (
  threadId: ThreadId,
  worktreeAnswer?: { readonly path: string; readonly stays: boolean },
) =>
  afterwards(
    Orchestrator.OrchestratorV2.use((orchestrator) =>
      orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make(`delete:${threadId}:${worktreeAnswer?.stays}`),
        threadId,
        ...(worktreeAnswer === undefined ? {} : { worktreeAnswer }),
      }),
    ),
  );
const removeProject = (projectId: ProjectId) =>
  afterwards(
    ProjectService.ProjectService.use((projects) =>
      projects.delete({ commandId: CommandId.make(`remove:${projectId}`), projectId, force: true }),
    ),
  );

const toStay = "Its worktree was kept when its thread was deleted";
const gone = "Thread was deleted";

describe("a worktree that was to stay when its thread was deleted", () => {
  it.effect.each([
    { name: "by itself", by: "thread" as const, rule: OFF },
    { name: "with its project", by: "project" as const, rule: OFF },
    {
      name: "in a project with a rule of its own",
      by: "thread" as const,
      rule: { ...OFF, ofProject: true },
    },
  ])("stays when the rule is switched on later: $name", ({ by, rule }) =>
    Effect.gen(function* () {
      const { fs, repo, addWorktree } = yield* makeRepository;
      const kept = yield* addWorktree("kept");
      const later = yield* addWorktree("later");
      const other = ProjectId.make("other");
      yield* during(rule)(
        Effect.gen(function* () {
          yield* createProject(home, repo);
          yield* createProject(other, `${repo}/other`);
          const threadId = yield* createThread("kept", "kept", kept);
          yield* createThread("later", "later", later, other);
          yield* by === "thread" ? deleteThread(threadId) : removeProject(home);
          yield* sweep;
        }),
      );

      // Switched on, off and on again. Somebody who deletes now was told that the worktree goes.
      yield* during(ON)(
        Effect.gen(function* () {
          assert.deepEqual(yield* sweep, [`kept kept: ${toStay}`]);
          yield* deleteThread(ThreadId.make("later"));
          assert.sameMembers(yield* sweep, [`kept kept: ${toStay}`, `later removed: ${gone}`]);
        }),
      );
      yield* during(OFF)(sweep);
      assert.deepEqual(yield* during(ON)(sweep), [`kept kept: ${toStay}`]);
      assert.equal(yield* fs.readFileString(`${kept}/notes.txt`), "kept\n");
      assert.isFalse(yield* fs.exists(later));
    }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );

  it.effect.each([
    { first: OFF, last: ON, stays: false },
    { first: ON, last: OFF, stays: true },
  ])(
    "goes by the last deletion when several threads used it, stays: $stays",
    ({ first, last, stays }) =>
      Effect.gen(function* () {
        const { fs, repo, addWorktree } = yield* makeRepository;
        const worktree = yield* addWorktree("shared");
        const firstId = yield* during(first)(
          Effect.gen(function* () {
            yield* createProject(home, repo);
            const threadId = yield* createThread("first", "shared", worktree);
            yield* createThread("last", "shared", worktree);
            yield* deleteThread(threadId);
            yield* sweep;
            return threadId;
          }),
        );
        assert.isTrue(yield* fs.exists(worktree), `${firstId} left it to the other thread`);
        yield* during(last)(deleteThread(ThreadId.make("last")));

        const report = yield* during(ON)(sweep);
        assert.equal(yield* fs.exists(worktree), stays);
        if (stays) assert.sameMembers(report, [`first kept: ${toStay}`, `last kept: ${toStay}`]);
        else assert.include(report.join("\n"), `removed: ${gone}`);
      }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );

  it.effect.each([
    { rule: ON, answer: true, stays: true },
    { rule: OFF, answer: false, stays: false },
    // A page of an older version, a phone, or nobody was asked.
    { rule: ON, answer: undefined, stays: false },
    { rule: OFF, answer: undefined, stays: true },
  ])(
    "goes by what was answered, else by the rule: $rule.worktreeOnDelete, $answer",
    ({ rule, answer, stays }) =>
      Effect.gen(function* () {
        const { fs, repo, addWorktree } = yield* makeRepository;
        const worktree = yield* addWorktree("asked");
        const own = yield* addWorktree("own");
        const at = yield* DateTime.now;
        // Subagents that go with the thread: one in its worktree, one in a worktree of its own.
        const subagent = (name: string, branch: string, worktreePath: string) =>
          threadCreatedEvent(
            `created:${name}`,
            makeThread(ThreadId.make(name), at, {
              projectId: home,
              branch,
              worktreePath,
              lineage: {
                parentThreadId: ThreadId.make("asked"),
                rootThreadId: ThreadId.make("asked"),
                relationshipToParent: "subagent",
              },
            }),
          );
        yield* during(rule)(
          Effect.gen(function* () {
            yield* createProject(home, repo);
            const threadId = yield* createThread("asked", "asked", worktree);
            yield* EventSink.EventSinkV2.use((sink) =>
              sink.write({
                events: [subagent("beside", "asked", worktree), subagent("apart", "own", own)],
              }),
            );
            yield* deleteThread(
              threadId,
              answer === undefined ? undefined : { path: worktree, stays: answer },
            );
          }),
        );
        const report = (yield* during(ON)(sweep)).join("\n");
        assert.equal(yield* fs.exists(`${worktree}/notes.txt`), stays, report);
        assert.include(report, stays ? `asked kept: ${toStay}` : `removed: ${gone}`);
        // Nobody was asked about that one, so the rule of that time decides.
        assert.equal(yield* fs.exists(`${own}/notes.txt`), !rule.worktreeOnDelete, report);
      }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );

  it.effect("stays by the answer about a thread that was given the worktree of another one", () =>
    Effect.gen(function* () {
      const { fs, repo, addWorktree } = yield* makeRepository;
      const worktree = yield* addWorktree("given");
      const report = yield* during(ON)(
        Effect.gen(function* () {
          yield* createProject(home, repo);
          const owner = yield* createThread("owner", "given", worktree);
          // As after "Choose folder" for a thread whose own folder is gone.
          const guest = yield* createThread("guest", null, worktree);
          yield* deleteThread(owner);
          yield* deleteThread(guest, { path: worktree, stays: true });
          return yield* sweep;
        }),
      );
      assert.deepEqual(report, [`owner kept: ${toStay}`]);
      assert.isTrue(yield* fs.exists(`${worktree}/notes.txt`));
    }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );

  it.effect("goes when it was deleted elsewhere while the question stood open", () =>
    Effect.gen(function* () {
      const { fs, repo, addWorktree } = yield* makeRepository;
      const worktree = yield* addWorktree("twice");
      yield* during(OFF)(
        Effect.gen(function* () {
          yield* createProject(home, repo);
          const threadId = yield* createThread("twice", "twice", worktree);
          yield* deleteThread(threadId);
          yield* deleteThread(threadId, { path: worktree, stays: false });
        }),
      );
      assert.deepEqual(yield* during(ON)(sweep), [`twice removed: ${gone}`]);
      assert.isFalse(yield* fs.exists(worktree));
    }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );

  it.effect("stays with a worktree around it whose thread was deleted before", () =>
    Effect.gen(function* () {
      const { fs, repo, addWorktree } = yield* makeRepository;
      const outer = yield* addWorktree("outer");
      const inner = `${outer}/inner`;
      yield* fs.makeDirectory(inner);
      yield* fs.writeFileString(`${inner}/notes.txt`, "inner\n");
      yield* during(ON)(
        Effect.gen(function* () {
          yield* createProject(home, repo);
          const threadId = yield* createThread("outer", "outer", outer);
          yield* createThread("inner", "outer", inner);
          yield* deleteThread(threadId);
          assert.deepEqual(yield* sweep, ["outer kept: Shared by 2 threads"]);
        }),
      );
      yield* during(OFF)(deleteThread(ThreadId.make("inner")));
      assert.sameMembers(yield* during(ON)(sweep), [
        "outer kept: Shared by 2 threads",
        `inner kept: ${toStay}`,
      ]);
      assert.equal(yield* fs.readFileString(`${inner}/notes.txt`), "inner\n");

      // Once somebody removed the folder inside, nothing is left that is to stay.
      yield* fs.remove(inner, { recursive: true });
      assert.include((yield* during(ON)(sweep)).join("\n"), `outer removed: ${gone}`);
    }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );

  it.effect(
    "stays as a folder of several repositories when the project's own checkout is gone",
    () =>
      Effect.gen(function* () {
        const { fs, repo, addWorktree } = yield* makeRepository;
        const folder = `${yield* addWorktree("unused")}-several`;
        const other = `${folder}/other`;
        yield* fs.makeDirectory(other, { recursive: true });
        yield* fs.writeFileString(`${other}/notes.txt`, "other\n");
        yield* during(OFF)(
          Effect.gen(function* () {
            yield* createProject(home, repo);
            yield* deleteThread(yield* createThread("several", "several", `${folder}/checkout`));
          }),
        );
        assert.deepEqual(yield* during(ON)(sweep), [`several kept: ${toStay}`]);
        // Nor does it go with a thread that used one of the checkouts that are left.
        yield* during(ON)(
          Effect.gen(function* () {
            yield* deleteThread(yield* createThread("other", "other", other));
          }),
        );
        assert.sameMembers(yield* during(ON)(sweep), [
          `several kept: ${toStay}`,
          "other kept: Shared by 2 threads",
        ]);
        assert.equal(yield* fs.readFileString(`${other}/notes.txt`), "other\n");
      }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );

  it.effect.each([
    { name: "a subagent that is still listed", live: true },
    { name: "the record of a version that noted nothing", live: false },
  ])("with $name", ({ live }) =>
    Effect.gen(function* () {
      const { fs, repo, addWorktree } = yield* makeRepository;
      const worktree = yield* addWorktree("older");
      const at = yield* DateTime.now;
      const write = (name: string, overrides: Partial<OrchestrationV2AppThread>) =>
        EventSink.EventSinkV2.use((sink) =>
          sink.write({
            events: [
              threadCreatedEvent(
                `created:${name}`,
                makeThread(ThreadId.make(name), at, {
                  projectId: home,
                  branch: "older",
                  worktreePath: worktree,
                  ...overrides,
                }),
              ),
            ],
          }),
        );
      const report = yield* during(OFF)(
        Effect.gen(function* () {
          yield* createProject(home, repo);
          if (!live) return yield* write("owner", { deletedAt: at });
          const owner = yield* createThread("owner", "older", worktree);
          yield* deleteThread(owner);
          yield* write("child", {
            lineage: {
              parentThreadId: owner,
              rootThreadId: owner,
              relationshipToParent: "subagent",
            },
          });
        }),
      ).pipe(Effect.andThen(during(ON)(sweep)));
      // Nobody knows what was said then, so the rule goes on as before.
      assert.deepEqual(report, live ? [] : [`owner removed: ${gone}`]);
      assert.equal(yield* fs.exists(worktree), live);
    }).pipe(Effect.scoped, Effect.provide(layerMachine)),
  );
});
