import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { RESTART_GOES_ON_NOTICE } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EffectOutbox from "../src/orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../src/orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecovery from "../src/orchestration-v2/ProviderRuntimeRecoveryService.ts";
import { CUT_TURN_NOTE } from "../src/orchestration-v2/restartCutTurnNote.ts";
import type { HostMemory } from "../src/orchestration-v2/restartLane.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import { type CapturedTurn, makeCapturingCodexAdapter } from "../testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";

const GIB = 1024 ** 3;
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

const until = Effect.fnUntraced(function* <E, R>(check: Effect.Effect<boolean, E, R>) {
  for (let tries = 0; !(yield* check); tries++) {
    if (tries === 1_000) return yield* Effect.die("It did not happen.");
    yield* TestClock.withLive(Effect.sleep("5 millis"));
  }
});

/** A server on a database that others used before: its recovery, then its real worker. */
const startServer = Effect.fnUntraced(function* (
  hostMemory?: HostMemory,
  // The turn runs until the server is gone.
  holdTurn: Effect.Effect<void> = Effect.never,
) {
  const sql = yield* SqlClient.SqlClient;
  const started = yield* Ref.make<ReadonlyArray<{ threadId: ThreadId; second: number }>>([]);
  const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const adapter = makeCapturingCodexAdapter(captured, {
    response: "unused",
    modelSelection,
    holdTurn,
  });
  const beganAt = yield* Clock.currentTimeMillis;
  const runtime = yield* Layer.build(
    ProviderReplayHarness.layerWithRegistry(
      { name: "restart-one-by-one" },
      ProviderAdapterRegistry.layerFromAdapters([
        {
          ...adapter,
          openSession: (input) =>
            Effect.map(adapter.openSession(input), (session) => ({
              ...session,
              startTurn: Effect.fnUntraced(function* (
                turn: Parameters<typeof session.startTurn>[0],
              ) {
                const second = ((yield* Clock.currentTimeMillis) - beganAt) / 1_000;
                yield* session.startTurn(turn);
                yield* Ref.update(started, (all) => [...all, { threadId: turn.threadId, second }]);
              }),
            })),
        },
      ]),
      {
        runEffectWorker: false,
        continueThreadsAfterServerUpdate: true,
        databaseLayer: Layer.succeed(SqlClient.SqlClient, sql),
        settings: {
          providerInstances: {
            [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
          },
        },
      },
    ),
  );
  const orchestrator = Context.get(runtime, Orchestrator.OrchestratorV2);
  const outbox = Context.get(runtime, EffectOutbox.EffectOutboxV2);
  const recovery = Context.get(runtime, ProviderRuntimeRecovery.ProviderRuntimeRecoveryService);
  yield* recovery.recover;
  yield* orchestrator.recoverDelegatedTasks;
  const worker = yield* EffectWorker.runDaemonWithOptions(
    hostMemory === undefined ? {} : { hostMemory },
  ).pipe(Effect.provideContext(runtime), Effect.forkScoped);

  const runs = (threadId: ThreadId) =>
    Effect.map(orchestrator.getThreadProjection(threadId), (projection) => projection.runs);
  const send = (threadId: ThreadId, text: string) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
  return {
    orchestrator,
    started: Ref.get(started),
    sentTo: (threadId: ThreadId) =>
      Effect.map(Ref.get(captured), (turns) =>
        turns.flatMap((turn) => (turn.threadId === threadId ? [turn.text] : [])),
      ),
    runs,
    send,
    startedCount: (count: number) =>
      until(Effect.map(Ref.get(started), (all) => all.length >= count)),
    startThread: Effect.fnUntraced(function* (name: string) {
      const threadId = ThreadId.make(name);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create:${name}`),
        threadId,
        projectId: ProjectId.make("project"),
        title: name,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* send(threadId, "work");
      return threadId;
    }),
    working: (threadId: ThreadId) =>
      until(
        Effect.map(orchestrator.getThreadProjection(threadId), (projection) =>
          projection.providerTurns.some((turn) => turn.status === "running"),
        ),
      ),
    restartJob: Effect.fnUntraced(function* (threadId: ThreadId) {
      const cut = (yield* runs(threadId))[0]!;
      const job = yield* outbox.get(`effect:restart-continuation:${cut.id}`);
      return Option.getOrThrow(job).status;
    }),
    // SIGKILL: nothing is written any more, and nothing is put in order.
    kill: Fiber.interrupt(worker),
    // A normal stop, in the server's own order.
    stop: Fiber.interrupt(worker).pipe(
      Effect.andThen(recovery.prepareForShutdown),
      Effect.andThen(recovery.reconcile("shutdown")),
    ),
    notices: (threadId: ThreadId) =>
      Effect.map(orchestrator.getThreadProjection(threadId), ({ turnItems }) =>
        turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : [])),
      ),
  };
});

const names = (count: number) => Array.from({ length: count }, (_, index) => `thread-${index}`);
const cutThreads = Effect.fnUntraced(function* (count: number) {
  const server = yield* startServer();
  const threadIds = yield* Effect.forEach(names(count), server.startThread);
  yield* Effect.forEach(threadIds, server.working);
  yield* server.kill;
  yield* TestClock.adjust("1 second");
  return threadIds;
});

describe("Spec: many threads after a restart", () => {
  it.effect(
    "three go on at once, then one every ten seconds; none is lost, none goes on twice",
    () =>
      Effect.gen(function* () {
        const threadIds = yield* cutThreads(6);
        const server = yield* startServer();
        yield* server.startedCount(3);
        const early = new Set((yield* server.started).map(({ threadId }) => threadId));
        for (const threadId of threadIds) {
          assert.deepEqual(yield* server.notices(threadId), [RESTART_GOES_ON_NOTICE]);
          if (!early.has(threadId)) assert.equal(yield* server.restartJob(threadId), "pending");
        }
        for (const count of [4, 5, 6]) {
          yield* TestClock.adjust("10 seconds");
          yield* server.startedCount(count);
        }
        yield* TestClock.adjust("2 minutes");
        const started = yield* server.started;
        assert.deepEqual(
          started.map(({ second }) => second),
          [0, 0, 0, 10, 20, 30],
        );
        assert.sameMembers(
          started.map(({ threadId }) => threadId),
          threadIds,
        );
        for (const threadId of threadIds) {
          yield* server.working(threadId);
          const runs = yield* server.runs(threadId);
          assert.deepEqual(
            runs.map((run) => run.restartContinuationOfRunId),
            [undefined, runs[0]!.id],
          );
        }
      }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
  );

  it.effect(
    "a message starts a waiting thread at once, and its restart job makes no second turn",
    () =>
      Effect.gen(function* () {
        const threadIds = yield* cutThreads(5);
        const server = yield* startServer();
        yield* server.startedCount(3);
        const early = new Set((yield* server.started).map(({ threadId }) => threadId));
        const [asked, other] = threadIds.filter((threadId) => !early.has(threadId));
        assert.equal(yield* server.restartJob(asked!), "pending");

        yield* server.send(asked!, "now");
        yield* server.startedCount(4);
        // Without a turn of its own: the clock has not moved.
        yield* until(Effect.map(server.restartJob(asked!), (status) => status === "succeeded"));
        yield* TestClock.adjust("10 seconds");
        yield* server.startedCount(5);
        yield* TestClock.adjust("2 minutes");

        assert.deepEqual(
          (yield* server.started).slice(3).map(({ threadId, second }) => [threadId, second]),
          [
            [asked, 0],
            [other, 10],
          ],
        );
        const { runs, messages } = yield* server.orchestrator.getThreadProjection(asked!);
        assert.lengthOf(runs, 2);
        assert.isUndefined(runs[1]!.restartContinuationOfRunId);
        assert.equal(messages.find((message) => message.runId === runs[1]!.id)?.text, "now");
        assert.deepEqual(yield* server.sentTo(asked!), ["now"]);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
  );

  it.effect(
    "a message nobody typed starts a waiting thread at once and takes the cut turn along",
    () =>
      Effect.gen(function* () {
        const threadIds = yield* cutThreads(5);
        const server = yield* startServer(undefined, Effect.void);
        yield* server.startedCount(3);
        const early = new Set((yield* server.started).map(({ threadId }) => threadId));
        const [helped, scheduled] = threadIds.filter((threadId) => !early.has(threadId));
        const sendFrom = (threadId: ThreadId, text: string, sender: object = {}) =>
          server.orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`send:${text}`),
            threadId,
            messageId: MessageId.make(`message:${text}`),
            text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "mcp",
            ...sender,
          });
        const completed = (threadId: ThreadId, count: number) =>
          until(
            Effect.map(
              server.runs(threadId),
              (runs) => runs.filter(({ status }) => status === "completed").length === count,
            ),
          );
        yield* sendFrom(helped!, "the helper is done");
        yield* sendFrom(scheduled!, "the nightly check", {
          createdBy: "user",
          creationSource: "web",
          scheduledTaskId: ScheduledTaskId.make("nightly"),
        });
        yield* server.startedCount(5);
        for (const [threadId, text] of [
          [helped!, "the helper is done"],
          [scheduled!, "the nightly check"],
        ] as const) {
          const sent = (yield* server.sentTo(threadId))[0]!;
          assert.include(sent, CUT_TURN_NOTE);
          assert.include(sent, text);
          yield* until(Effect.map(server.restartJob(threadId), (status) => status === "succeeded"));
          yield* completed(threadId, 1);
          const { messages } = yield* server.orchestrator.getThreadProjection(threadId);
          assert.isTrue(messages.some((message) => message.text === text));
        }
        // The next one finds the cut turn told of already.
        yield* sendFrom(helped!, "the second helper is done");
        yield* completed(helped!, 2);
        assert.notInclude((yield* server.sentTo(helped!))[1]!, CUT_TURN_NOTE);

        yield* TestClock.adjust("2 minutes");
        assert.sameDeepMembers(
          (yield* server.started).slice(3).map(({ threadId, second }) => [threadId, second]),
          [helped, scheduled, helped].map((threadId) => [threadId, 0]),
        );
        for (const threadId of [helped!, scheduled!])
          for (const run of yield* server.runs(threadId))
            assert.isUndefined(run.restartContinuationOfRunId);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
  );

  it.effect.each([{ end: "normal stop" }, { end: "sudden death" }])(
    "a $end while threads wait loses none and continues none twice",
    ({ end }) =>
      Effect.gen(function* () {
        const threadIds = yield* cutThreads(5);
        const first = yield* startServer();
        yield* first.startedCount(3);
        const early = new Set((yield* first.started).map(({ threadId }) => threadId));
        yield* Effect.forEach(early, first.working);
        const sql = yield* SqlClient.SqlClient;
        let database: Layer.Layer<SqlClient.SqlClient> = Layer.succeed(SqlClient.SqlClient, sql);
        if (end === "normal stop") yield* first.stop;
        else {
          // The disk as it is at this moment: nothing the first server does later reaches it.
          const fs = yield* FileSystem.FileSystem;
          const file = `${yield* fs.makeTempDirectoryScoped({ prefix: "restart-story-" })}/state.sqlite`;
          yield* sql`VACUUM INTO ${file}`;
          database = SqlitePersistence.layerFromPath(file).pipe(
            Layer.provide(NodeServices.layer),
            Layer.orDie,
          );
        }
        yield* TestClock.adjust("1 second");

        yield* Effect.gen(function* () {
          const second = yield* startServer();
          yield* second.startedCount(3);
          for (const count of [4, 5]) {
            yield* TestClock.adjust("10 seconds");
            yield* second.startedCount(count);
          }
          yield* TestClock.adjust("2 minutes");
          const started = yield* second.started;
          assert.deepEqual(
            started.map((turn) => turn.second),
            [0, 0, 0, 10, 20],
          );
          assert.sameMembers(
            started.map(({ threadId }) => threadId),
            threadIds,
          );
          for (const threadId of threadIds) {
            const cuts = early.has(threadId) ? 2 : 1;
            assert.lengthOf(yield* second.runs(threadId), cuts + 1);
            assert.deepEqual(
              yield* second.notices(threadId),
              Array.from({ length: cuts }, () => RESTART_GOES_ON_NOTICE),
            );
          }
        }).pipe(Effect.provide(database));
      }).pipe(Effect.provide([SqlitePersistence.layerMemory, NodeServices.layer]), Effect.scoped),
  );

  it.effect("the fourth waits for free memory, and says so by staying in the line", () =>
    Effect.gen(function* () {
      const threadIds = yield* cutThreads(4);
      const available = yield* Ref.make(2.9 * GIB);
      const server = yield* startServer(
        Effect.map(Ref.get(available), (availableMemoryBytes) => ({
          availableMemoryBytes,
          totalMemoryBytes: 8 * GIB,
        })),
      );
      yield* server.startedCount(3);
      yield* Effect.forEach(
        (yield* server.started).map(({ threadId }) => threadId),
        server.working,
      );
      yield* TestClock.adjust("60 seconds");
      const early = new Set((yield* server.started).map(({ threadId }) => threadId));
      const waiting = threadIds.find((threadId) => !early.has(threadId))!;
      assert.equal(yield* server.restartJob(waiting), "pending");
      yield* Ref.set(available, 3 * GIB);
      yield* TestClock.adjust("10 seconds");
      yield* server.startedCount(4);
      assert.isAtLeast((yield* server.started)[3]!.second, 60);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
  );

  it.effect("a parent does not give up a child that waits for its turn", () =>
    Effect.gen(function* () {
      const before = yield* startServer();
      // Threads cut at the same moment go on by name, so the child is the fourth.
      const threadIds = yield* Effect.forEach(["a", "b", "c"], before.startThread);
      yield* Effect.forEach(threadIds, before.working);
      const parentId = threadIds[0]!;
      const parentRun = (yield* before.runs(parentId))[0]!;
      yield* before.orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate"),
        parentThreadId: parentId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "review",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const task = Effect.fnUntraced(function* (server: typeof before) {
        return (yield* server.orchestrator.getThreadProjection(parentId)).subagents[0]!;
      });
      const childId = (yield* task(before)).childThreadId!;
      yield* before.working(childId);
      yield* before.kill;
      yield* TestClock.adjust("1 second");

      const server = yield* startServer();
      yield* server.startedCount(3);
      assert.notInclude(
        (yield* server.started).map(({ threadId }) => threadId),
        childId,
      );
      assert.equal((yield* server.runs(childId))[0]?.status, "cancelled");
      yield* TestClock.adjust("9 seconds");
      assert.include(yield* task(server), { status: "running", result: null });
      yield* TestClock.adjust("1 second");
      yield* server.startedCount(4);
      yield* server.working(childId);
      assert.include(yield* task(server), { status: "running", result: null });
      assert.lengthOf(yield* server.runs(parentId), 2);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
  );
});
