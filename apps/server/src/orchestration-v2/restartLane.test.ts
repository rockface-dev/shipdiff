import { assert, it } from "@effect/vitest";
import { CommandId, EventId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import type { HostMemory } from "./restartLane.ts";

const GIB = 1024 ** 3;
const memory = (available: number, total = 8 * GIB): HostMemory =>
  Effect.succeed({ availableMemoryBytes: available, totalMemoryBytes: total });
const runOf = (name: string) => RunId.make(`run:${name}`);
const threadOf = (name: string) => ThreadId.make(`thread:${name}`);

const addThread = Effect.fnUntraced(function* (
  name: string,
  overrides: Parameters<typeof makeRun>[3] = { status: "cancelled" },
  parent?: string,
) {
  const now = yield* DateTime.now;
  const thread = makeThread(threadOf(name), now);
  const lineage =
    parent === undefined
      ? thread.lineage
      : {
          ...thread.lineage,
          parentThreadId: threadOf(parent),
          relationshipToParent: "subagent" as const,
        };
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      threadCreatedEvent(`${name}:thread`, { ...thread, lineage }),
      runEvent(`${name}:run`, "run.created", makeRun(threadOf(name), runOf(name), now, overrides)),
    ],
  });
});

const restartJob = (
  name: string,
  more: { readonly cause?: "provider_exit"; readonly processLossCount?: number } = {},
) => ({
  id: `effect:${name}`,
  commandId: CommandId.make(`command:${name}`),
  threadId: threadOf(name),
  request: {
    type: "provider-runtime.continue" as const,
    sourceRunId: runOf(name),
    ...more,
  },
});

/** The turn that continues `name`: at work, or done. */
const continued = Effect.fnUntraced(function* (name: string, status: "running" | "completed") {
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      runEvent(
        `${name}:again:${status}`,
        status === "running" ? "run.created" : "run.updated",
        makeRun(threadOf(name), RunId.make(`run:${name}:again`), yield* DateTime.now, {
          status,
          ordinal: 2,
          restartContinuationOfRunId: runOf(name),
        }),
      ),
    ],
  });
});

/** Runs the real worker on `jobs` and tells which one was taken in which second. */
const taken = Effect.fnUntraced(function* (
  jobs: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>,
  hostMemory?: HostMemory,
) {
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const sink = yield* EventSink.EventSinkV2;
  const beganAt = yield* Clock.currentTimeMillis;
  const queue = yield* Queue.unbounded<readonly [string, number]>();
  yield* outbox.enqueue(jobs);
  const layerWorker = EffectWorker.layer.pipe(
    Layer.provide(Layer.succeed(EffectOutbox.EffectOutboxV2, outbox)),
    Layer.provide(
      Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: (effect) =>
            Effect.gen(function* () {
              const name = effect.id.slice(7);
              const second = ((yield* Clock.currentTimeMillis) - beganAt) / 1_000;
              yield* continued(name, "running").pipe(
                Effect.provideService(EventSink.EventSinkV2, sink),
                Effect.orDie,
              );
              yield* Queue.offer(queue, [name, second]);
            }),
        }),
      ),
    ),
  );
  yield* EffectWorker.runDaemonWithOptions(hostMemory === undefined ? {} : { hostMemory }).pipe(
    Effect.provide(layerWorker),
    Effect.forkScoped,
  );
  return queue;
});

const { layerAll } = makePersistenceLayers();
type Services = EffectOutbox.EffectOutboxV2 | EventSink.EventSinkV2 | Scope.Scope;
const fresh = <E>(body: Effect.Effect<void, E, Services>) =>
  body.pipe(Effect.provide(Layer.fresh(layerAll)), Effect.scoped, Effect.orDie);
const test = <E>(name: string, body: () => Effect.Effect<void, E, Services>) =>
  it.effect(name, () => fresh(body()));

const names = ["a", "b", "c", "d", "e"];

test("with little memory the next ones still go on while fewer than three are at work", () =>
  Effect.gen(function* () {
    yield* Effect.forEach(names, (name) => addThread(name));
    const queue = yield* taken(
      names.map((name) => restartJob(name)),
      memory(GIB),
    );
    const seconds = (yield* Queue.takeN(queue, 3)).map(([, second]) => second);
    for (const ended of ["a", "b"]) {
      yield* continued(ended, "completed");
      yield* TestClock.adjust("10 seconds");
      seconds.push((yield* Queue.take(queue))[1]);
    }
    assert.deepEqual(seconds, [0, 0, 0, 10, 20]);
  }));

/** Threads that were cut, in the order in which they go on; `parents` names those above some. */
const cut = Effect.fnUntraced(function* (
  order: ReadonlyArray<string>,
  parents: Readonly<Record<string, string>>,
) {
  yield* Effect.forEach(order, (name) => addThread(name, { status: "cancelled" }, parents[name]));
  return yield* taken(
    order.map((name) => restartJob(name)),
    memory(GIB),
  );
});
const nextAfter = (queue: Queue.Queue<readonly [string, number]>, seconds: number) =>
  TestClock.adjust(`${seconds} seconds`).pipe(Effect.andThen(Queue.take(queue)));

test("with little memory, parents that wait for their children do not hold them back", () =>
  Effect.gen(function* () {
    // Not cut itself: its parent waits for it, and it waits for its own child.
    yield* addThread("between", { status: "completed" }, "a3");
    const parents = { c1: "a1", c2: "a2", c3: "between" };
    const queue = yield* cut(["a1", "a2", "a3", "b-alone", "c1", "c2", "c3"], parents);
    yield* Queue.takeN(queue, 3);
    assert.deepEqual(yield* nextAfter(queue, 10), ["c1", 10]);
    assert.deepEqual(yield* nextAfter(queue, 10), ["c2", 20]);
    assert.deepEqual(yield* nextAfter(queue, 10), ["c3", 30]);
    yield* TestClock.adjust("55 seconds");
    // The one with nobody above it still waits, until fewer than three are at work.
    yield* Effect.forEach(["c1", "c2", "c3", "a1"], (name) => continued(name, "completed"));
    assert.deepEqual(yield* nextAfter(queue, 5), ["b-alone", 90]);
  }));

test("with little memory, children wait too once three count as at work, at any depth", () =>
  Effect.gen(function* () {
    const parents = { d1: "a1", e1: "d1", f1: "a1" };
    const queue = yield* cut(["a1", "a2", "a3", "d1", "e1", "f1"], parents);
    yield* Queue.takeN(queue, 3);
    assert.deepEqual(yield* nextAfter(queue, 10), ["d1", 10]);
    assert.deepEqual(yield* nextAfter(queue, 10), ["e1", 20]);
    yield* TestClock.adjust("55 seconds");
    // a2, a3 and e1 are at work. After e1 it is d1's turn to work, so f1 waits for both.
    yield* continued("e1", "completed");
    yield* TestClock.adjust("60 seconds");
    yield* continued("d1", "completed");
    assert.deepEqual(yield* nextAfter(queue, 5), ["f1", 140]);
  }));

test("with little memory, a chain that waits for its last thread holds no stranger back", () =>
  Effect.gen(function* () {
    // Only a3 works, or waits for a person; the two above it wait for it.
    const queue = yield* cut(["a1", "a2", "a3", "b-alone"], { a2: "a1", a3: "a2" });
    yield* Queue.takeN(queue, 3);
    assert.deepEqual(yield* nextAfter(queue, 10), ["b-alone", 10]);
  }));

test("with little memory, a child whose next try is not due yet holds no stranger back", () =>
  Effect.gen(function* () {
    const first = ["a1", "a2", "a3", "b-alone"];
    yield* Effect.forEach(first, (name) => addThread(name));
    yield* addThread("c1", { status: "cancelled" }, "a1");
    const availableAt = DateTime.add(yield* DateTime.now, { seconds: 60 });
    const queue = yield* taken(
      [...first.map((name) => restartJob(name)), { ...restartJob("c1"), availableAt }],
      memory(GIB),
    );
    yield* Queue.takeN(queue, 3);
    assert.deepEqual(yield* nextAfter(queue, 10), ["b-alone", 10]);
    yield* TestClock.adjust("55 seconds");
    yield* continued("a2", "completed");
    assert.deepEqual(yield* nextAfter(queue, 5), ["c1", 70]);
  }));

test("a later retry looks at the memory like any other", () =>
  Effect.gen(function* () {
    const first = names.slice(0, 3);
    const retries = ["r1", "r2", "r3"];
    yield* Effect.forEach([...first, ...retries], (name) => addThread(name));
    const availableAt = DateTime.add(yield* DateTime.now, { seconds: 60 });
    const queue = yield* taken(
      [
        ...first.map((name) => restartJob(name)),
        ...retries.map((name) => ({ ...restartJob(name), availableAt })),
      ],
      memory(GIB),
    );
    yield* Queue.takeN(queue, 3);
    yield* TestClock.adjust("85 seconds");
    yield* continued("a", "completed");
    assert.deepEqual(yield* nextAfter(queue, 5), ["r1", 90]);
  }));

it.effect.each([
  { reading: "fails", hostMemory: Effect.die("no reading") },
  { reading: "says 0", hostMemory: memory(0) },
  { reading: "never comes", hostMemory: Effect.never },
  { reading: "is enough on a large computer", hostMemory: memory(5 * GIB, 64 * GIB) },
])("a memory reading that $reading holds no thread back", ({ hostMemory }) =>
  fresh(
    Effect.gen(function* () {
      yield* Effect.forEach(["x", "y", "z"], (name) =>
        addThread(name, { status: "running", restartContinuationOfRunId: runOf("old") }),
      );
      const waiting = names.slice(0, 4);
      yield* Effect.forEach(waiting, (name) => addThread(name));
      const asked = yield* Deferred.make<void>();
      const queue = yield* taken(
        waiting.map((name) => restartJob(name)),
        Deferred.succeed(asked, undefined).pipe(Effect.andThen(hostMemory)),
      );
      yield* Queue.takeN(queue, 3);
      yield* TestClock.adjust("10 seconds");
      yield* Deferred.await(asked);
      // The reading is given up after five seconds.
      yield* TestClock.adjust("5 seconds");
      assert.isAtMost((yield* Queue.take(queue))[1], 15);
    }),
  ),
);

test("a job that starts no agent, or follows a lost provider process, waits for nobody", () =>
  Effect.gen(function* () {
    yield* Effect.forEach(names.slice(0, 4), (name) => addThread(name));
    yield* Effect.forEach(["stopped", "archived", "exited", "too-often"], (name) =>
      addThread(name),
    );
    const now = yield* DateTime.now;
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make("stop"),
          type: "turn-item.updated",
          threadId: threadOf("stopped"),
          runId: runOf("stopped"),
          occurredAt: now,
          payload: {
            id: TurnItemId.make("stop"),
            type: "run_interrupt_request",
            threadId: threadOf("stopped"),
            runId: runOf("stopped"),
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: "Interrupt requested",
            message: "Stop",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("archive"),
          type: "thread.archived",
          threadId: threadOf("archived"),
          occurredAt: now,
          payload: { ...makeThread(threadOf("archived"), now), archivedAt: now },
        },
      ],
    });
    const queue = yield* taken([
      ...names.slice(0, 4).map((name) => restartJob(name)),
      restartJob("stopped"),
      restartJob("archived"),
      restartJob("exited", { cause: "provider_exit" }),
      restartJob("too-often", { processLossCount: 4 }),
    ]);
    const first = (yield* Queue.takeN(queue, 7)).map(([name]) => name);
    assert.includeMembers(first, ["stopped", "archived", "exited", "too-often"]);
    yield* TestClock.adjust("10 seconds");
    assert.equal((yield* Queue.take(queue))[1], 10);
  }));
