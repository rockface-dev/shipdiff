import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  EventId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as StorageCleanup from "../storageCleanup.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  makeCheckpoint,
  makeCheckpointScope,
  makeRollbackAdapter,
  workspaceFoldersTestLayer,
} from "../../testkit/CheckpointFixtures.ts";
import {
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER as driver,
  TEST_PROVIDER_INSTANCE_ID as instanceId,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { SHARED_WORKSPACE_RESTORE_MESSAGE } from "./CheckpointRestoreSafety.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const layerDatabase = SqlitePersistence.layerMemory;
const layerVcsProcess = VcsProcess.layer.pipe(Layer.provide(NodeServices.layer));
const layerTest = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  layerDatabase,
  layerVcsProcess,
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ServerSettings.layerTest(),
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
  GitVcsDriver.layer.pipe(
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-deleted-thread-work-config-" }),
    ),
    Layer.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
  ),
  ProviderReplayHarness.layerWithRegistry(
    { name: "deleted-thread-work" },
    ProviderAdapterRegistry.layerFromAdapters([makeRollbackAdapter({ instanceId, driver })]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: { [instanceId]: { driver, enabled: true } } },
    },
  ).pipe(Layer.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
  Layer.fresh(CheckpointService.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        workspaceFoldersTestLayer(),
        CheckpointStore.layer.pipe(
          Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(layerVcsProcess))),
        ),
      ),
    ),
    Layer.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
  ),
);

const threadId = ThreadId.make("thread:reverted");
const otherId = ThreadId.make("thread:deleted");
const subagentId = ThreadId.make("thread:deleted:subagent");
const childOf = (
  lineage: Pick<OrchestrationV2AppThreadLineage, "relationshipToParent" | "sideChat">,
): OrchestrationV2AppThreadLineage => ({
  parentThreadId: threadId,
  rootThreadId: threadId,
  ...lineage,
});

/** The server's own clean-up on the same database. Only what the threads here never use is a stub. */
const cleanUp = Effect.gen(function* () {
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
      find: () => Effect.succeed(null),
    } as unknown as TaskFolders.TaskFolders["Service"]),
    Effect.provideService(ServerActivation, Effect.never),
  );
  yield* Context.get(context, StorageCleanup.StorageCleanup).runNow;
});

// The checkpoint is ten minutes old, and the other agent stopped this many minutes ago.
it.live.each([
  { name: "worked after the checkpoint", stopped: 5, refused: true },
  { name: "stopped before the checkpoint", stopped: 15, refused: false },
  {
    name: "was a fork that worked after it",
    stopped: 5,
    refused: true,
    lineage: childOf({ relationshipToParent: "fork" }),
  },
  {
    name: "was a side chat",
    stopped: 5,
    refused: false,
    lineage: childOf({ relationshipToParent: "fork", sideChat: true }),
  },
  {
    name: "was a side chat whose subagent worked after it",
    stopped: 5,
    refused: false,
    lineage: childOf({ relationshipToParent: "fork", sideChat: true }),
    workedAsSubagent: true,
  },
  {
    name: "had a subagent that worked after it",
    stopped: 5,
    refused: true,
    workedAsSubagent: true,
  },
  {
    name: "was the reverted thread's own subagent",
    stopped: 5,
    refused: false,
    lineage: childOf({ relationshipToParent: "subagent" }),
  },
  {
    name: "was a fork that worked after it, and the reverted thread is its captain",
    stopped: 5,
    refused: true,
    lineage: childOf({ relationshipToParent: "subagent" }),
    begunAs: childOf({ relationshipToParent: "fork" }),
  },
  {
    name: "lives, and the reverted thread is the captain of this fork",
    stopped: 5,
    refused: true,
    lineage: childOf({ relationshipToParent: "subagent" }),
    begunAs: childOf({ relationshipToParent: "fork" }),
    alive: true,
  },
  { name: "worked after it and was moved away", stopped: 5, refused: true, left: "moved" },
  {
    name: "had a subagent that worked after it and was moved away with it",
    stopped: 5,
    refused: true,
    workedAsSubagent: true,
    left: "moved",
  },
  {
    name: "worked after it, was moved away and went on there",
    stopped: 5,
    refused: true,
    left: "moved",
    wentOn: true,
  },
  {
    name: "worked after it, went back to the project's folder and went on there",
    stopped: 5,
    refused: true,
    left: "switched",
    wentOn: true,
  },
  {
    name: "left, came back after it, and left again",
    stopped: 5,
    refused: true,
    left: "moved",
    wentOn: true,
    cameBack: true,
  },
  {
    name: "stopped before it, was moved away and went on there",
    stopped: 15,
    refused: false,
    left: "moved",
    wentOn: true,
  },
  {
    name: "lives, worked after it, was moved away and went on there",
    stopped: 5,
    refused: true,
    left: "moved",
    wentOn: true,
    alive: true,
  },
  {
    name: "lives, stopped before it, was moved away and went on there",
    stopped: 15,
    refused: false,
    left: "moved",
    wentOn: true,
    alive: true,
  },
])("file restore where the other thread $name, refused: $refused", (testCase) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const vcs = yield* VcsProcess.VcsProcess;
    const sql = yield* SqlClient.SqlClient;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const checkpoints = yield* CheckpointService.CheckpointServiceV2;
    const now = yield* DateTime.now;
    const capturedAt = DateTime.subtract(now, { minutes: 10 });
    const stoppedAt = DateTime.subtract(now, { minutes: testCase.stopped });

    const cwd = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-deleted-thread-work-" }),
    );
    const git = (...args: ReadonlyArray<string>) =>
      vcs.run({ operation: "deletedThreadWork.test.git", command: "git", cwd, args });
    const write = (name: string) => fs.writeFileString(`${cwd}/${name}`, `${name}\n`);
    yield* write("README.md");
    yield* git("init", "-b", "main");
    yield* git("config", "user.email", "deleted-thread@test.local");
    yield* git("config", "user.name", "Deleted Thread");
    yield* git("add", ".");
    yield* git("commit", "-m", "initial commit");

    const providerThreadId = ProviderThreadId.make("provider-thread:reverted");
    const scope = makeCheckpointScope(threadId, CheckpointScopeId.make("scope"), capturedAt, {
      providerThreadId,
      cwd,
    });
    // The other agent's file is in the checkpoint only when it had stopped by then.
    if (testCase.stopped > 10) yield* write("other.txt");
    yield* checkpoints.captureBaseline({ scope, ordinalWithinScope: 0 });
    yield* write("other.txt");
    yield* write("mine.txt");
    const checkpoint = makeCheckpoint(threadId, scope.id, 0, capturedAt, {
      ref: yield* CheckpointService.checkpointRefForScopeOrdinal({
        scopeId: scope.id,
        ordinalWithinScope: 0,
      }),
    });
    const workerId = testCase.workedAsSubagent ? subagentId : otherId;
    const otherProviderThreadId = ProviderThreadId.make("provider-thread:deleted");
    const elsewhereRoot = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-deleted-thread-project-" }),
    );
    // A repository too: the clean-up leaves the scopes of any other folder alone.
    yield* git("init", "-b", "main", elsewhereRoot);
    // What a run of the other agent leaves: the scope as the server makes it, and its turn.
    const work = Effect.fnUntraced(function* (ordinal: number, folder: string, until: number) {
      const startedAt = DateTime.subtract(now, { minutes: until + 1 });
      const completedAt = DateTime.subtract(now, { minutes: until });
      const nodeId = NodeId.make(`node:deleted:${ordinal}`);
      const workerScope = yield* checkpoints.prepareRootRunScope({
        threadId: workerId,
        runId: RunId.make(`run:deleted:${ordinal}`),
        rootNodeId: nodeId,
        providerThreadId: otherProviderThreadId,
        cwd: folder,
        createdAt: startedAt,
      });
      const repositoryScope = makeCheckpointScope(
        workerId,
        CheckpointScopeId.make("scope:deleted:repository"),
        startedAt,
        { cwd: folder, kind: "manual", parentScopeId: workerScope.id, repositoryPath: "/tracked" },
      );
      return [
        checkpointScopeCreatedEvent(`deleted:scope:${ordinal}`, workerScope),
        // The new place has no such repository, so that scope goes on naming the old folder.
        ...(folder === cwd && !testCase.alive
          ? [checkpointScopeCreatedEvent(`deleted:repository:${ordinal}`, repositoryScope)]
          : []),
        {
          id: EventId.make(`deleted:turn:${ordinal}`),
          type: "provider-turn.updated" as const,
          threadId: workerId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: completedAt,
          payload: {
            id: ProviderTurnId.make(`turn:deleted:${ordinal}`),
            providerThreadId: otherProviderThreadId,
            nodeId,
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal,
            status: "completed" as const,
            startedAt,
            completedAt,
          },
        },
      ];
    });
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({
      events: [
        threadCreatedEvent(
          "reverted",
          makeThread(threadId, capturedAt, {
            worktreePath: cwd,
            activeProviderThreadId: providerThreadId,
          }),
        ),
        providerThreadUpdatedEvent(
          "reverted:provider-thread",
          makeProviderThread(threadId, providerThreadId, capturedAt, {
            providerSessionId: ProviderSessionId.make("session:reverted"),
            nativeThreadRef: { driver, nativeId: "native:reverted", strength: "strong" },
          }),
        ),
        checkpointScopeCreatedEvent("reverted:scope", scope),
        checkpointCapturedEvent("reverted:checkpoint", checkpoint),
        runEvent(
          "reverted:run",
          "run.created",
          makeRun(threadId, RunId.make("run:reverted"), capturedAt, { providerThreadId }),
        ),
        threadCreatedEvent(
          "deleted",
          makeThread(otherId, capturedAt, {
            worktreePath: cwd,
            ...(testCase.lineage === undefined ? {} : { lineage: testCase.lineage }),
            ...(testCase.begunAs === undefined
              ? {}
              : { takenOver: { at: DateTime.formatIso(now), lineage: testCase.begunAs } }),
          }),
        ),
        ...(testCase.workedAsSubagent
          ? [
              threadCreatedEvent(
                "deleted:subagent",
                makeThread(subagentId, capturedAt, {
                  worktreePath: cwd,
                  lineage: {
                    parentThreadId: otherId,
                    relationshipToParent: "subagent",
                    rootThreadId: testCase.lineage?.rootThreadId ?? otherId,
                  },
                }),
              ),
            ]
          : []),
        runEvent(
          "deleted:run",
          "run.created",
          makeRun(workerId, RunId.make("run:deleted"), stoppedAt),
        ),
        ...(testCase.cameBack
          ? [...(yield* work(1, cwd, 17)), ...(yield* work(2, elsewhereRoot, 15))]
          : []),
        ...(yield* work(3, cwd, testCase.stopped)),
      ],
    });

    if (testCase.left !== undefined) {
      const home = ProjectId.make(`project:${otherId}`);
      const elsewhere = ProjectId.make("project:elsewhere");
      for (const projectId of [home, elsewhere]) {
        const at = DateTime.formatIso(capturedAt);
        yield* sql`INSERT INTO projection_projects ${sql.insert({
          project_id: projectId,
          title: projectId,
          workspace_root: elsewhereRoot,
          scripts_json: "[]",
          created_at: at,
          updated_at: at,
        })}`;
      }
      yield* orchestrator.dispatch(
        testCase.left === "moved"
          ? {
              type: "thread.workspace.move",
              commandId: CommandId.make("leave"),
              threadId: otherId,
              projectId: elsewhere,
              worktreePath: null,
              expectedProjectId: home,
              expectedWorktreePath: cwd,
            }
          : {
              type: "thread.metadata.update",
              commandId: CommandId.make("leave"),
              threadId: otherId,
              worktreePath: null,
            },
      );
      const { thread } = yield* orchestrator.getThreadProjection(workerId);
      assert.isNull(thread.worktreePath);
      assert.isTrue(yield* fs.exists(`${cwd}/other.txt`));
      if (testCase.wentOn) {
        yield* sink.write({ events: yield* work(4, elsewhereRoot, 2) });
      }
    }

    if (!testCase.alive) {
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete"),
        threadId: otherId,
      });
      yield* worker.drain();
      // The real deletion takes a subagent along and leaves no run to ask.
      const runs = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ${workerId}
      `;
      assert.lengthOf(runs, 0);
    }
    // Every sweep meets the rows that stay again.
    yield* Effect.andThen(cleanUp, cleanUp);

    const rollback = yield* orchestrator
      .dispatch({
        type: "checkpoint.rollback",
        commandId: CommandId.make("rollback"),
        threadId,
        checkpointId: checkpoint.id,
        scopeId: scope.id,
      })
      .pipe(Effect.result);
    yield* worker.drain();
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    assert.isNull(thread.rollbackFailure ?? null);
    const refusal = Result.isFailure(rollback) ? String(rollback.failure.cause) : null;
    assert.equal(yield* fs.exists(`${cwd}/other.txt`), testCase.refused || testCase.stopped > 10);
    assert.equal(yield* fs.exists(`${cwd}/mine.txt`), testCase.refused);
    assert.equal(refusal, testCase.refused ? SHARED_WORKSPACE_RESTORE_MESSAGE : null);
    // Of a thread that left, its own scope stays, and nothing of the repository.
    const scopes = yield* sql<{ readonly cwd: string; readonly left: string | null }>`
      SELECT json_extract(payload_json, '$.cwd') AS cwd,
        (SELECT group_concat(key) FROM json_each(payload_json, '$.leftFolders')) AS "left"
      FROM orchestration_v2_projection_checkpoint_scopes WHERE thread_id = ${workerId}
    `;
    const left = testCase.cameBack ? `${cwd},${elsewhereRoot}` : cwd;
    const row = testCase.wentOn ? { cwd: elsewhereRoot, left } : { cwd, left: null };
    assert.deepEqual(scopes, testCase.left === undefined && !testCase.alive ? [] : [row]);
  }).pipe(Effect.scoped, Effect.provide(Layer.fresh(layerTest))),
);
