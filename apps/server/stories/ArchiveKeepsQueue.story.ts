import { assert, describe, it } from "@effect/vitest";
import { ScheduledTaskId, type ThreadId } from "@t3tools/contracts/baseSchemas";

import { threadHasUnfinishedWork } from "../src/orchestration-v2/Orchestrator.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

/** Every message that still waits, in order, and whether it waits for a person. */
const waiting = (threadId: ThreadId, expected: Array<string>) =>
  Story.projection(threadId, (p) => {
    const queued = p.runs.filter((run) => run.status === "queued");
    assert.deepEqual(
      queued.map((run) => p.messages.find(({ id }) => id === run.userMessageId)?.text),
      expected,
    );
    assert.isTrue(queued.every((run) => run.queueHeld === true));
  });

describe("Spec: archiving keeps what a person has waiting", () => {
  const story = Story.make({ name: "archive-keeps-queue" });

  it.effect("a stopped thread comes back with its messages, and each is sent once", () => {
    const t1 = Thread.ref("archive-stopped");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(
        Thread.queue(t1, "first waiting"),
        Thread.queue(t1, "from an agent", { createdBy: "agent", creationSource: "mcp" }),
        Thread.queue(t1, "from a task", { scheduledTaskId: ScheduledTaskId.make("schedule:a") }),
        Thread.queue(t1, "second waiting"),
      ),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      Story.when(Thread.archive(t1)),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
      Story.runs(t1, [
        "interrupted",
        "queued:held",
        "cancelled:held",
        "cancelled:held",
        "queued:held",
      ]),

      // Nor does it keep the folder from becoming a project, before a person has the thread back.
      Story.projection(t1, (p) => assert.isFalse(threadHasUnfinishedWork(p))),

      // Neither a restart, nor the return, nor the queue's own sweep starts one.
      Story.reconcile(),
      Story.resumeQueuedRuns(),
      Story.when(Thread.unarchive(t1)),
      Story.resumeQueuedRuns(),
      waiting(t1, ["first waiting", "second waiting"]),
      Story.projection(t1, (p) => assert.isTrue(threadHasUnfinishedWork(p))),
      Story.shell(t1, (shell) => assert.isNull(shell.activeRunId)),

      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, /first waiting/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, /second waiting/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["interrupted", "completed", "cancelled:held", "cancelled:held", "completed"]),
    );
  });

  it.effect("a turn that ends only after the thread is back does not start the next one", () => {
    const t1 = Thread.ref("archive-running");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "waiting")),
      Story.when(Thread.archive(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1, requestRuntimeRestart: true }),
      Story.when(Thread.unarchive(t1)),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
      waiting(t1, ["waiting"]),
      Story.runs(t1, ["interrupted", "queued:held"]),
    );
  });

  it.effect.each(["stopped", "running"] as const)(
    "the task of a child archived while %s ends, and its parent can be archived",
    (when) => {
      const parent = Thread.ref(`archive-parent-${when}`);
      const child = Thread.ref(`archive-child-${when}`);
      const stops = [
        Story.call(Provider.interruptTurn, { threadId: child }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(child)),
      ];
      const unloads = [
        Story.call(Provider.unloadThread, { threadId: child }),
        Story.succeed(Provider.unloadThread),
      ];
      const task = (status: string) =>
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, status);
          assert.equal(p.subagents[0]?.result === null, status === "running");
        });
      return story(
        Story.runningTurn(parent, "delegate a review"),
        Story.when(Thread.delegate(parent, "review it", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.queue(child, "waiting")),
        ...(when === "stopped"
          ? [
              Story.when(Thread.stop(child)),
              ...stops,
              task("running"),
              Story.when(Thread.archive(child)),
              ...unloads,
            ]
          : [Story.when(Thread.archive(child)), ...stops, ...unloads]),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        task("interrupted"),
        Story.when(Thread.archive(parent)),
        ...unloads,
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.when(Thread.unarchive(child)),
        Story.resumeQueuedRuns(),
        waiting(child, ["waiting"]),
      );
    },
  );

  it.effect.each(["before", "after"] as const)(
    "a rewind that fails %s the thread is back lets go of nothing",
    (failed) => {
      const rewind = Story.make({
        name: `archive-rewind-${failed}`,
        expectedFailedEffects: ["provider-thread.rollback"],
      });
      const t1 = Thread.ref(`archive-rewind-${failed}`);
      const back = Story.when(Thread.unarchive(t1));
      const failedAttempts = Array.from({ length: 4 }, () => [
        Story.call(Provider.rollbackThread, { threadId: t1 }),
        Story.fail(Provider.rollbackThread, Provider.rollbackError("rewind failed")),
        Story.advance("5 minutes"),
      ]).flat();
      return rewind(
        Story.runningTurn(t1, "limited"),
        Story.when(Thread.queue(t1, "waiting")),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Usage limit reached",
            class: "usage_limit",
            code: "usage_limit",
            resetInMs: 60 * 60_000,
          }),
        ),
        Story.when(Thread.rollback(t1, 0, { restoreFiles: false })),
        Story.call(Provider.rollbackThread, { threadId: t1 }),
        Story.when(Thread.archive(t1)),
        ...(failed === "after" ? [back] : []),
        Story.fail(Provider.rollbackThread, Provider.rollbackError("rewind failed")),
        Story.advance("5 minutes"),
        ...failedAttempts,
        ...(failed === "before" ? [back] : []),
        Story.advance("61 minutes"),
        Story.resumeQueuedRuns(),
        waiting(t1, ["waiting"]),
      );
    },
  );

  it.effect("a restarted compaction that completes all the same lets go of nothing", () => {
    const restarts = Story.make({
      name: "archive-restarted-compaction",
      continueThreadsAfterServerUpdate: true,
    });
    const t1 = Thread.ref("archive-restarted-compaction");
    const compaction = [
      Story.call(Provider.compactThread, { threadId: t1, text: "/compact" }),
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(t1)),
    ];
    return restarts(
      Story.runningTurn(t1, "hello"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.send(t1, "/compact")),
      compaction,
      Story.when(Thread.queue(t1, "waiting")),
      Story.reconcile("startup"),
      compaction,
      Story.when(Thread.archive(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnCompleted(t1)),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.unarchive(t1)),
      Story.resumeQueuedRuns(),
      waiting(t1, ["waiting"]),
    );
  });
});
