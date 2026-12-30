import { ScheduledTaskId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { type CommandBuilder, projectionOf } from "../testkit/story/ThreadCommands.ts";

/** The first message of a thread that asks for a new worktree and waits for its setup. */
const launch = (
  threadId: ThreadId,
  text: string,
  options?: Parameters<typeof Thread.send>[2],
): CommandBuilder => {
  const send = Thread.send(threadId, text, options);
  return {
    ...send,
    build: (ctx, target) =>
      send.build(ctx, target, target).pipe(
        Effect.map((command) =>
          command.type === "message.dispatch"
            ? {
                ...command,
                dispatchMode: {
                  type: "defer_start",
                  workspaceStrategy: { type: "worktree", baseRef: "main" },
                },
              }
            : command,
        ),
      ),
  } as CommandBuilder;
};

/** What the launch service reports about the thread's first run. */
const setup = (threadId: ThreadId, step: "fail" | "retry" | "release"): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: `prepared-run.${step}`,
  threadId,
  build: Effect.fn("Story.setup")(function* (ctx, target) {
    const { runs } = yield* projectionOf(ctx.orchestrator, target);
    const run = { commandId: ctx.nextCommandId(step), threadId: target, runId: runs[0]!.id };
    if (step !== "fail") return { type: `prepared-run.${step}` as const, ...run };
    return {
      type: "prepared-run.fail" as const,
      ...run,
      failure: {
        class: "validation_error" as const,
        message: "Setup script exited with 1.",
        code: null,
        retryable: false,
      },
    };
  }),
});

/** The worktree is made and bound, then its setup script runs, as in the launch service. */
const scriptRuns = (threadId: ThreadId, options?: Parameters<typeof Thread.send>[2]) => [
  Story.when(Thread.create(threadId)),
  Story.when(launch(threadId, "first", options)),
  Story.when(Thread.updateMetadata(threadId, { worktreePath: process.cwd() })),
];

const failsWithTwoWaiting = (threadId: ThreadId) => [
  ...scriptRuns(threadId),
  Story.when(Thread.queue(threadId, "second")),
  Story.when(Thread.queue(threadId, "third")),
  Story.when(setup(threadId, "fail")),
  Story.runs(threadId, ["failed", "queued:held", "queued:held"]),
];

const turn = (threadId: ThreadId, text: string) => [
  ...Story.turnStarts(threadId, new RegExp(`${text}$`)),
  Story.emit(Provider.turnCompleted(threadId)),
];

describe("Spec: messages that wait behind a setup script that fails", () => {
  const story = Story.make({ name: "failed-setup-holds" });

  it.effect("wait until Retry worked, also when it fails again, and follow the first", () => {
    const t1 = Thread.ref("failed-setup-retry");
    return story(
      ...failsWithTwoWaiting(t1),
      Story.when(setup(t1, "retry")),
      Story.runs(t1, ["preparing", "queued", "queued"]),
      Story.when(setup(t1, "fail")),
      Story.runs(t1, ["failed", "queued:held", "queued:held"]),
      Story.when(setup(t1, "retry")),
      Story.when(setup(t1, "release")),
      ...turn(t1, "first"),
      ...turn(t1, "second"),
      ...turn(t1, "third"),
      Story.runs(t1, ["completed", "completed", "completed"]),
    );
  });

  it.effect("go out with Resume", () => {
    const t1 = Thread.ref("failed-setup-resume");
    return story(
      ...failsWithTwoWaiting(t1),
      Story.when(Thread.resumeQueue(t1)),
      ...turn(t1, "second"),
      ...turn(t1, "third"),
      Story.runs(t1, ["failed", "completed", "completed"]),
    );
  });

  it.effect('go out with "Send now", the chosen one first', () => {
    const t1 = Thread.ref("failed-setup-send-now");
    return story(
      ...failsWithTwoWaiting(t1),
      Story.when(Thread.startQueued(t1, 1)),
      ...turn(t1, "third"),
      ...turn(t1, "second"),
    );
  });

  it.effect("go out behind a new message", () => {
    const t1 = Thread.ref("failed-setup-new-message");
    return story(
      ...failsWithTwoWaiting(t1),
      Story.when(Thread.send(t1, "fourth")),
      ...turn(t1, "fourth"),
      ...turn(t1, "second"),
      ...turn(t1, "third"),
    );
  });

  it.effect("still wait after a restart, and Resume still sends them", () => {
    const t1 = Thread.ref("failed-setup-restart");
    return story(
      ...failsWithTwoWaiting(t1),
      Story.reconcile("shutdown"),
      Story.reconcile("startup"),
      Story.resumeQueuedRuns(),
      Story.runs(t1, ["failed", "queued:held", "queued:held"]),
      Story.when(Thread.resumeQueue(t1)),
      ...turn(t1, "second"),
      ...turn(t1, "third"),
    );
  });

  it.effect("wait, but the task whose first run failed goes on with its next one", () => {
    const t1 = Thread.ref("failed-setup-task");
    const scheduledTaskId = ScheduledTaskId.make("task:failed-setup");
    return story(
      ...scriptRuns(t1, { scheduledTaskId }),
      Story.when(Thread.queue(t1, "from the person")),
      Story.when(Thread.queue(t1, "next check", { scheduledTaskId, freshContext: true })),
      Story.when(setup(t1, "fail")),
      ...turn(t1, "next check"),
      Story.runs(t1, ["failed", "queued:held", "completed"]),
    );
  });

  it.effect("are none in a thread whose script failed before: a new message starts at once", () => {
    const t1 = Thread.ref("failed-setup-old-thread");
    return story(
      ...scriptRuns(t1),
      Story.when(setup(t1, "fail")),
      Story.reconcile("startup"),
      Story.when(Thread.send(t1, "later")),
      ...turn(t1, "later"),
      Story.when(Thread.queue(t1, "and more")),
      ...turn(t1, "and more"),
      Story.projection(t1, ({ runs }) => {
        assert.isFalse(runs.some((run) => run.queueHeld === true));
      }),
    );
  });
});
