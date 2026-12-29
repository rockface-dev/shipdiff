import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  EventId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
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
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const layerDatabase = SqlitePersistence.layerMemory;
const layerVcsProcess = VcsProcess.layer.pipe(Layer.provide(NodeServices.layer));
const layerTest = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  layerDatabase,
  layerVcsProcess,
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
])("file restore where a deleted thread $name, refused: $refused", (testCase) =>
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
    yield* (yield* EventSink.EventSinkV2).write({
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
        {
          id: EventId.make("deleted:turn"),
          type: "provider-turn.updated",
          threadId: workerId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: stoppedAt,
          payload: {
            id: ProviderTurnId.make("turn:deleted"),
            providerThreadId: otherProviderThreadId,
            nodeId: NodeId.make("node:deleted"),
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: stoppedAt,
            completedAt: stoppedAt,
          },
        },
      ],
    });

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

    const rollback = orchestrator.dispatch({
      type: "checkpoint.rollback",
      commandId: CommandId.make("rollback"),
      threadId,
      checkpointId: checkpoint.id,
      scopeId: scope.id,
    });
    if (testCase.refused) {
      const error = yield* Effect.flip(rollback);
      assert.equal(String(error.cause), SHARED_WORKSPACE_RESTORE_MESSAGE);
    } else {
      yield* rollback;
    }
    yield* worker.drain();
    const { thread } = yield* orchestrator.getThreadProjection(threadId);
    assert.isNull(thread.rollbackFailure ?? null);
    assert.equal(yield* fs.exists(`${cwd}/mine.txt`), testCase.refused);
    assert.equal(yield* fs.exists(`${cwd}/other.txt`), testCase.refused || testCase.stopped > 10);
  }).pipe(Effect.scoped, Effect.provide(Layer.fresh(layerTest))),
);
