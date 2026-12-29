import { assert, it } from "@effect/vitest";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import type { CheckpointStore } from "./CheckpointStore.ts";
import { makeCaptureTurnStart } from "./turnStart.ts";

const message = (store: object) =>
  makeCaptureTurnStart({
    hasCheckpointRef: () => Effect.succeed(false),
    ...store,
  } as unknown as CheckpointStore["Service"])({
    cwd: "/folder",
    checkpointRef: CheckpointRef.make("refs/t3/scope/ordinal/1"),
    runOrdinal: 2,
    excludePaths: undefined,
  });

it.effect("many changes hold up one message, and the next one is captured again", () =>
  Effect.gen(function* () {
    let captures = 0;
    const deleted: Array<string> = [];
    const send = message({
      copyCheckpointRefIfUnchanged: () => Effect.succeed(false),
      captureCheckpoint: () => {
        captures += 1;
        return captures === 1 ? Effect.never : Effect.succeed(null);
      },
      deleteCheckpointRefs: ({ checkpointRefs }: { checkpointRefs: ReadonlyArray<string> }) =>
        Effect.sync(() => deleted.push(...checkpointRefs)),
    });
    const first = yield* Effect.forkChild(send, { startImmediately: true });
    yield* TestClock.adjust("5 seconds");
    yield* Fiber.join(first);
    assert.deepEqual(deleted, ["refs/t3/scope/ordinal/2-start"]);
    yield* send;
    assert.equal(captures, 2);
    assert.lengthOf(deleted, 1);
  }),
);

it.effect("a folder that is too slow holds a message for five seconds, and then rests", () =>
  Effect.gen(function* () {
    let looks = 0;
    const send = message({
      copyCheckpointRefIfUnchanged: () => {
        looks += 1;
        return Effect.never;
      },
    });
    const first = yield* Effect.forkChild(send, { startImmediately: true });
    yield* TestClock.adjust("4900 millis");
    assert.isUndefined(first.pollUnsafe());
    yield* TestClock.adjust("100 millis");
    yield* Fiber.join(first);
    yield* send;
    assert.equal(looks, 1);
    yield* TestClock.adjust("10 minutes");
    const later = yield* Effect.forkChild(send, { startImmediately: true });
    assert.equal(looks, 2);
    yield* Fiber.interrupt(later);
  }),
);

it.effect("a message that is stopped, or whose look fails, leaves the next one its look", () =>
  Effect.gen(function* () {
    let looks = 0;
    const send = message({
      copyCheckpointRefIfUnchanged: () => {
        looks += 1;
        return looks === 1 ? Effect.never : Effect.fail("unreadable");
      },
    });
    const stopped = yield* Effect.forkChild(send, { startImmediately: true });
    yield* Fiber.interrupt(stopped);
    yield* send;
    assert.equal(looks, 2);
    yield* send;
    assert.equal(looks, 3);
  }),
);
