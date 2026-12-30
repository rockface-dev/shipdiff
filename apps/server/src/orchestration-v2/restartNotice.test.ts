import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { makeRun, makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import { withRestartNotice } from "./restartNotice.ts";

it.effect("a finished turn that lost no work is not told that it goes on", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread");
    const run = makeRun(threadId, RunId.make("run"), now, {
      activeAttemptId: RunAttemptId.make("attempt"),
    });
    const events = [threadCreatedEvent("any", makeThread(threadId, now))];
    // The stop wrote the job while the work still ran, and then closed the session in order.
    const job = {
      id: `effect:restart-continuation:${run.id}`,
      commandId: CommandId.make("stop"),
      threadId,
      request: { type: "provider-runtime.continue" as const, sourceRunId: run.id },
    };
    const told = yield* withRestartNotice({
      events,
      effects: [job],
      projection: { thread: makeThread(threadId, now), runs: [run], providerTurns: [] },
      outbox: { get: () => Effect.succeedNone },
      projections: {
        getThreadRecords: () => Effect.die("not read"),
        getMessagesById: () => Effect.die("not read"),
      },
      noticeId: () => TurnItemId.make("notice"),
      allocateEventId: () => Effect.succeed(EventId.make("event")),
      now,
    });
    assert.deepEqual(told, events);
  }),
);
