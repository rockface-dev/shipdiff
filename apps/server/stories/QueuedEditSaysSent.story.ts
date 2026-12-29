import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { assert, describe, it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

/** How the queued run `text` looked before and after it left the queue, and the events since. */
function leftQueue(events: ReadonlyArray<OrchestrationV2DomainEvent>, text: string) {
  const messageId = events.flatMap((event) =>
    event.type === "message.updated" && event.payload.text === text ? [event.payload.id] : [],
  )[0];
  let before: OrchestrationV2Run | undefined;
  for (const [index, event] of events.entries()) {
    if (event.type !== "run.created" && event.type !== "run.updated") continue;
    if (event.payload.userMessageId !== messageId) continue;
    if (event.payload.status !== "queued") {
      const moved = events
        .slice(index)
        .some(
          (later) =>
            later.type === "message.updated" &&
            later.payload.id === messageId &&
            later.payload.runId !== event.payload.id,
        );
      return { before, after: event.payload, moved };
    }
    before = event.payload;
  }
  return assert.fail(`"${text}" never left the queue`);
}

/** The web app tells these three apart by the first event alone (`watchQueuedRun.ts`). */
describe("Spec: what the first event of a queued message says when it leaves the queue", () => {
  const story = Story.make({ name: "queued-edit-says-sent" });

  it.effect("sent into a running turn, it keeps its place; removed, it does not", () => {
    const t1 = Thread.ref("queued-edit-running");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "sent now")),
      Story.when(Thread.queue(t1, "removed")),
      Story.when(Thread.promoteQueued(t1, 0)),
      Story.call(Provider.steerTurn, { threadId: t1, text: "sent now" }),
      Story.when(Thread.cancelQueued(t1, 0)),
      Story.events(t1, (events) => {
        const sent = leftQueue(events, "sent now");
        assert.equal(sent.after.status, "cancelled");
        assert.isNumber(sent.after.queuePosition);
        assert.isTrue(sent.moved);
        const removed = leftQueue(events, "removed");
        assert.equal(removed.after.status, "cancelled");
        assert.isNull(removed.after.queuePosition);
        assert.isFalse(removed.moved);
      }),
      Story.succeed(Provider.steerTurn),
    );
  });

  it.effect("sent with the start of a turn, it stops waiting for it; removed, it does not", () => {
    const parent = Thread.ref("queued-edit-parent");
    const t1 = Thread.ref("queued-edit-starting");
    return story(
      Story.runningTurn(parent, "seed"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, t1)),
      Story.when(Thread.send(t1, "first")),
      Story.call(Provider.forkThread, { threadId: t1 }),
      // The turn is still starting, so both wait for it.
      Story.when(Thread.queue(t1, "sent now")),
      Story.when(Thread.queue(t1, "removed")),
      Story.when(Thread.promoteQueued(t1, 0)),
      Story.when(Thread.promoteQueued(t1, 1)),
      Story.when(Thread.cancelQueued(t1, 1)),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(t1, /first[^]*sent now/),
      Story.events(t1, (events) => {
        const sent = leftQueue(events, "sent now");
        assert.equal(sent.after.status, "cancelled");
        assert.isNull(sent.after.queuePosition);
        assert.isDefined(sent.before?.steerWhenReadyRunId);
        assert.isUndefined(sent.after.steerWhenReadyRunId);
        assert.isTrue(sent.moved);
        const removed = leftQueue(events, "removed");
        assert.equal(removed.after.status, "cancelled");
        assert.isNull(removed.after.queuePosition);
        assert.isDefined(removed.after.steerWhenReadyRunId);
        assert.isFalse(removed.moved);
      }),
    );
  });
});
