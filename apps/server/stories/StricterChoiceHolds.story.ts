import {
  MessageId,
  ScheduledTaskId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { ProjectionStoreV2Shape } from "../src/orchestration-v2/ProjectionStore.ts";
import type { Step } from "../testkit/story/Step.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { type CommandBuilder, projectionOf } from "../testkit/story/ThreadCommands.ts";

/** A turn starts with `text`, and the provider is told to run it in `mode`. */
const startsIn = (
  threadId: ThreadId,
  text: string | RegExp,
  mode: RuntimeMode,
): ReadonlyArray<Step> => [
  Story.call(Provider.startTurn, { threadId, text }),
  {
    _tag: "Answer",
    op: Provider.startTurn,
    summary: `ok in ${mode}`,
    answer: (calls) =>
      calls.answer(Provider.startTurn, (view) => {
        assert.equal(view.raw.runtimePolicy.runtimeMode, mode);
        return Exit.succeed(undefined);
      }),
  },
  Story.emit(Provider.turnRunning(threadId)),
];

/** A shared session lets go of the thread, whose next turn opens one in the new mode. */
const unloads = (threadId: ThreadId) => [
  Story.call(Provider.unloadThread, { threadId }),
  Story.succeed(Provider.unloadThread),
];

const modes = (threadId: ThreadId, runtimeMode: RuntimeMode, kept: RuntimeMode | undefined) => [
  Story.projection(threadId, ({ thread }) => {
    assert.equal(thread.runtimeMode, runtimeMode);
    assert.equal(thread.nextRuntimeMode, kept);
  }),
  Story.shell(threadId, (shell) => {
    assert.equal(shell.runtimeMode, runtimeMode);
    assert.equal(shell.nextRuntimeMode, kept);
  }),
];

/** Like Claude: its session has one mode for good, and changing the thread's ends that session. */
const fixedMode = { capabilities: { sessions: { supportsRuntimeModeSwitchInSession: false } } };

describe("Spec: a stricter access mode chosen during a turn", () => {
  const story = Story.make({
    name: "stricter-choice-holds",
    continueThreadsAfterServerUpdate: true,
    providers: { codex: fixedMode },
  });

  it.effect("holds for the queued message, and the running turn keeps its own", () => {
    const t1 = Thread.ref("strict-queue");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "run a command")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      ...modes(t1, "full-access", "approval-required"),
      Story.runs(t1, ["running", "queued"]),
      // No client does anything from here on.
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, "run a command", "approval-required"),
      ...modes(t1, "approval-required", undefined),
    );
  });

  it.effect("is the thread's own mode once the turn ends with nothing queued", () => {
    const t1 = Thread.ref("strict-idle");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...modes(t1, "approval-required", undefined),
      Story.when(Thread.send(t1, "second")),
      ...startsIn(t1, "second", "approval-required"),
    );
  });

  it.effect("survives a restart of the server before the turn ended", () => {
    const t1 = Thread.ref("strict-restart");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "run a command")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      ...startsIn(t1, /^Continue where you left off/, "approval-required"),
      ...modes(t1, "approval-required", undefined),
      Story.emit(Provider.turnCompleted(t1)),
      // A restart holds the queue for a person, as before.
      Story.when(Thread.resumeQueue(t1)),
      ...startsIn(t1, "run a command", "approval-required"),
    );
  });

  it.effect.each([
    { later: "full-access", kept: undefined, next: "full-access" },
    { later: "auto-accept-edits", kept: "auto-accept-edits", next: "auto-accept-edits" },
  ] as const)("gives way to $later chosen after it, and does not come back", (choice) => {
    const t1 = Thread.ref(`strict-then-${choice.later}`);
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(Thread.setRuntimeMode(t1, choice.later)),
      ...modes(t1, "full-access", choice.kept),
      Story.emit(Provider.turnCompleted(t1)),
      ...(choice.kept ? unloads(t1) : []),
      ...startsIn(t1, "second", choice.next),
      ...modes(t1, choice.next, undefined),
    );
  });

  it.effect("still refuses a wider one, which leaves the stricter one standing", () => {
    const t1 = Thread.ref("strict-wider");
    return story(
      Story.when(Thread.create(t1, { runtimeMode: "auto" })),
      Story.when(Thread.send(t1, "first")),
      ...startsIn(t1, "first", "auto"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(Thread.setRuntimeMode(t1, "full-access")),
      Story.rejected(
        "OrchestratorDispatchError",
        /Stop the current turn to change the runtime mode/,
      ),
      ...modes(t1, "auto", "approval-required"),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, "second", "approval-required"),
    );
  });

  const agent = { createdBy: "agent", creationSource: "mcp" } as const;
  it.effect.each([
    { from: "Enter", send: Thread.send, options: { deliveryIntent: "steer" } },
    { from: "a restart", send: Thread.send, options: { deliveryIntent: "restart" } },
    { from: "a steer that names the turn", send: Thread.steer, options: {} },
    { from: "a restart that names the turn", send: Thread.restart, options: {} },
    {
      from: "another agent",
      send: Thread.steer,
      options: { ...agent, deliveryIntent: "steer", senderThreadId: Thread.ref("other") },
    },
    {
      from: "a scheduled task",
      send: Thread.steer,
      options: {
        creationSource: "server",
        deliveryIntent: "auto",
        scheduledTaskId: ScheduledTaskId.make("nightly"),
      },
    },
  ] as const)("keeps a message from $from out of the running turn", ({ from, send, options }) => {
    const t1 = Thread.ref(`strict-sent-by-${from.replaceAll(" ", "-")}`);
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      // Nothing is asked of the provider until the turn ends: no steer, no interrupt.
      Story.when(send(t1, "run a command", options)),
      Story.runs(t1, ["running", "queued"]),
      ...modes(t1, "full-access", "approval-required"),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, /run a command$/, "approval-required"),
      ...modes(t1, "approval-required", undefined),
    );
  });

  it.effect("lets a goal command sent as a restart stop the running turn and go first", () => {
    const t1 = Thread.ref("strict-goal");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(
        Thread.restart(t1, "/goal ship it", { ...agent, senderThreadId: Thread.ref("other") }),
      ),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.runs(t1, ["running", "queued", "queued"]),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      ...unloads(t1),
      ...startsIn(t1, /goal ship it/, "approval-required"),
      Story.runs(t1, ["interrupted", "queued", "running"]),
    );
  });

  it.effect(
    "lets a goal command typed beside the choice stop the running turn and go first",
    () => {
      const t1 = Thread.ref("strict-goal-typed");
      return story(
        Story.runningTurn(t1, "first"),
        Story.when(Thread.queue(t1, "second")),
        Story.when(Thread.setRuntimeMode(t1, "approval-required")),
        Story.when(Thread.send(t1, "/goal ship it", { deliveryIntent: "steer" })),
        Story.call(Provider.interruptTurn, { threadId: t1 }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(t1)),
        ...unloads(t1),
        ...startsIn(t1, /goal ship it/, "approval-required"),
        Story.runs(t1, ["interrupted", "queued", "running"]),
      );
    },
  );

  it.effect("keeps a goal command out of the turn of a provider for which it is only text", () => {
    const t1 = Thread.ref("strict-goal-as-text");
    return Story.make({
      name: "stricter-choice-goal-as-text",
      providers: { codex: { ...fixedMode, driver: "opencode" } },
    })(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(Thread.send(t1, "/goal ship it", { deliveryIntent: "steer" })),
      Story.runs(t1, ["running", "queued"]),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, /goal ship it$/, "approval-required"),
    );
  });

  const staysQueued = Story.rejected("OrchestratorDispatchError", /so it stays queued/);

  it.effect('"Send now" puts a waiting message first and starts it when the turn ends', () => {
    const t1 = Thread.ref("strict-send-now");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.queue(t1, "run a command")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(Thread.promoteQueued(t1, 1, { unattended: true })),
      staysQueued,
      Story.when(Thread.promoteQueued(t1, 1)),
      Story.runs(t1, ["running", "queued", "queued"]),
      Story.projection(t1, ({ runs }) => {
        const [, second, command] = runs;
        assert.isBelow(
          command!.queuePosition ?? command!.ordinal,
          second!.queuePosition ?? second!.ordinal,
        );
      }),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, "run a command", "approval-required"),
    );
  });

  it.effect('"Send now" on the message that is first says that it stays queued', () => {
    const t1 = Thread.ref("strict-send-now-first");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "run a command")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(Thread.promoteQueued(t1)),
      staysQueued,
      Story.runs(t1, ["running", "queued"]),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, "run a command", "approval-required"),
    );
  });

  it.effect('"Stop turn and send" for a queued skill still works, in the stricter mode', () => {
    const t1 = Thread.ref("strict-skill-restart");
    return Story.make({
      name: "stricter-choice-skill-restart",
      providers: {
        codex: {
          ...fixedMode,
          driver: "codex",
          needsOwnTurn: ({ text }: { readonly text: string }) =>
            Effect.succeed(text.includes("$review")),
        },
      },
    })(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "$review changes")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      // The refusal that offers to stop the turn, not the one that says it stays queued.
      Story.when(Thread.promoteQueued(t1)),
      Story.rejected("OrchestratorDispatchError", /Skills can't join/),
      ...modes(t1, "full-access", "approval-required"),
      Story.when(Thread.promoteQueued(t1, 0, { restartForSkill: "current" })),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      ...unloads(t1),
      ...startsIn(t1, "$review changes", "approval-required"),
      Story.runs(t1, ["interrupted", "running"]),
      ...modes(t1, "approval-required", undefined),
    );
  });

  it.effect("keeps the answer to a question asked in passing for the next turn", () => {
    const t1 = Thread.ref("strict-answer");
    return story(
      Story.runningTurn(t1, "first"),
      Story.emit(
        Provider.userInputRequest(t1, {
          id: "ask",
          responseMode: "message",
          questions: [{ id: "port", header: "Port", question: "Which port?", options: [] }],
        }),
      ),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(Thread.respond(t1, "ask", { answers: { port: "8080" } })),
      Story.runs(t1, ["running", "queued"]),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, /8080/, "approval-required"),
    );
  });

  it.effect("lets a steer in again once it is taken back", () => {
    const t1 = Thread.ref("strict-steer-again");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(Thread.setRuntimeMode(t1, "full-access")),
      Story.when(Thread.steer(t1, "also this")),
      Story.call(Provider.steerTurn, { threadId: t1, text: "also this" }),
      Story.succeed(Provider.steerTurn),
      Story.runs(t1, ["running"]),
    );
  });

  it.effect("leaves the turn the results of what it started itself", () => {
    const t1 = Thread.ref("strict-own-result");
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.when(
        Thread.queue(t1, "the check has ended", {
          createdBy: "agent",
          creationSource: "server",
          notification: {
            source: { kind: "delegated_task", taskIds: [] },
            outcome: "completed",
            summary: "The check has ended",
          },
        }),
      ),
      Story.call(Provider.steerTurn, { threadId: t1 }),
      Story.succeed(Provider.steerTurn),
      Story.runs(t1, ["running"]),
    );
  });

  it.effect.each([
    { sent: "after", like: "Codex", providers: { codex: {} }, kept: undefined },
    { sent: "before", like: "Claude", providers: { codex: fixedMode }, kept: "approval-required" },
  ] as const)(
    "does not join a message sent $sent it to a turn that was starting ($like)",
    ({ sent, providers, kept }) => {
      const source = Thread.ref(`strict-starting-source-${sent}`);
      const t1 = Thread.ref(`strict-starting-${sent}`);
      const choose = Story.when(Thread.setRuntimeMode(t1, "approval-required"));
      const send = Story.when(Thread.send(t1, "run a command", { deliveryIntent: "steer" }));
      return Story.make({ name: `stricter-choice-starting-${sent}`, providers })(
        Story.runningTurn(source, "seed"),
        Story.emit(Provider.turnCompleted(source)),
        Story.when(Thread.fork(source, t1)),
        Story.when(Thread.send(t1, "first")),
        // The turn has its mode by now, and has not started.
        Story.call(Provider.forkThread, { threadId: t1 }),
        ...(sent === "after" ? [choose, send] : [send, choose]),
        Story.succeed(Provider.forkThread),
        ...startsIn(t1, /first$/, "full-access"),
        Story.runs(t1, ["running", "queued"]),
        ...modes(t1, kept ? "full-access" : "approval-required", kept),
        Story.emit(Provider.turnCompleted(t1)),
        ...(kept ? unloads(t1) : []),
        ...startsIn(t1, /run a command$/, "approval-required"),
      );
    },
  );

  it.effect("lets a message that waited for the turn's start wait like any other", () => {
    const source = Thread.ref("strict-waited-source");
    const t1 = Thread.ref("strict-waited");
    const waits = (forTurn: boolean) =>
      Story.projection(t1, ({ runs }) => {
        const [first, second, command] = runs;
        assert.equal(command!.steerWhenReadyRunId, forTurn ? first!.id : undefined);
        // It keeps its place.
        assert.isBelow(
          second!.queuePosition ?? second!.ordinal,
          command!.queuePosition ?? command!.ordinal,
        );
      });
    return story(
      Story.runningTurn(source, "seed"),
      Story.emit(Provider.turnCompleted(source)),
      Story.when(Thread.fork(source, t1)),
      Story.when(Thread.send(t1, "first")),
      Story.call(Provider.forkThread, { threadId: t1 }),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.queue(t1, "run a command")),
      Story.when(Thread.promoteQueued(t1, 1)),
      waits(true),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.succeed(Provider.forkThread),
      ...startsIn(t1, /first$/, "full-access"),
      Story.runs(t1, ["running", "queued", "queued"]),
      waits(false),
      // "Send now" moves it first, as it does any other.
      Story.when(Thread.promoteQueued(t1, 1)),
      Story.emit(Provider.turnCompleted(t1)),
      ...unloads(t1),
      ...startsIn(t1, "run a command", "approval-required"),
      Story.runs(t1, ["completed", "queued", "running"]),
    );
  });

  // Like Codex: the thread has the new mode at once, its running turn does not.
  it.effect(
    "keeps a message out of a turn whose session changes its mode with the next one",
    () => {
      const t1 = Thread.ref("strict-next-turn");
      return Story.make({ name: "stricter-choice-next-turn" })(
        Story.runningTurn(t1, "first"),
        Story.when(Thread.setRuntimeMode(t1, "approval-required")),
        ...modes(t1, "approval-required", undefined),
        Story.when(Thread.send(t1, "run a command", { deliveryIntent: "steer" })),
        Story.runs(t1, ["running", "queued"]),
        Story.when(Thread.promoteQueued(t1)),
        staysQueued,
        Story.emit(Provider.turnCompleted(t1)),
        ...startsIn(t1, "run a command", "approval-required"),
      );
    },
  );

  it.effect("holds in a fork from its first message on, and still in the source", () => {
    const source = Thread.ref("strict-fork-source");
    const fork = Thread.ref("strict-fork");
    return story(
      Story.runningTurn(source, "seed"),
      Story.emit(Provider.turnCompleted(source)),
      Story.when(Thread.send(source, "second")),
      ...startsIn(source, "second", "full-access"),
      Story.when(Thread.setRuntimeMode(source, "approval-required")),
      Story.when(Thread.fork(source, fork)),
      ...modes(fork, "approval-required", undefined),
      ...modes(source, "full-access", "approval-required"),
    );
  });

  it.effect("holds for a delegated thread, which has a session of its own", () => {
    const parent = Thread.ref("strict-parent");
    const child = Thread.ref("strict-child");
    return story(
      Story.runningTurn(parent, "delegate"),
      Story.when(Thread.delegate(parent, "check", { as: child })),
      Story.turnStarts(child, /check/),
      Story.when(Thread.queue(child, "more")),
      Story.when(Thread.setRuntimeMode(child, "approval-required")),
      ...modes(child, "full-access", "approval-required"),
      ...modes(parent, "full-access", undefined),
      Story.emit(Provider.turnCompleted(child)),
      ...unloads(child),
      ...startsIn(child, "more", "approval-required"),
    );
  });

  it.effect("of a parent leaves a stricter delegated thread as it is", () => {
    const parent = Thread.ref("strict-wide-parent");
    const child = Thread.ref("strict-narrow-child");
    const delegate = Thread.delegate(parent, "check", { as: child });
    return story(
      Story.runningTurn(parent, "delegate"),
      Story.when(Thread.setRuntimeMode(parent, "auto")),
      Story.when({
        ...delegate,
        build: (ctx, threadId) =>
          delegate
            .build(ctx, threadId, threadId)
            .pipe(
              Effect.map((command) =>
                command.type === "delegated_task.request"
                  ? { ...command, runtimeMode: "approval-required" as const }
                  : command,
              ),
            ),
      } as CommandBuilder),
      ...startsIn(child, /check/, "approval-required"),
      ...modes(child, "approval-required", undefined),
      ...modes(parent, "full-access", "auto"),
      Story.when(Thread.queue(child, "more")),
      Story.emit(Provider.turnCompleted(child)),
      ...startsIn(child, "more", "approval-required"),
    );
  });
});

describe("Spec: a stricter access mode while background work holds the session", () => {
  const busyStory = (
    name: string,
    isBusy: () => boolean,
    wrapProjectionStore = (store: ProjectionStoreV2Shape) => store,
  ) =>
    Story.make({
      name,
      wrapProjectionStore,
      providers: {
        codex: {
          capabilities: {
            sessions: {
              supportsRuntimeModeSwitchInSession: false,
              supportsMultipleProviderThreadsPerSession: false,
            },
          },
          hasPendingBackgroundWork: Effect.sync(isBusy),
        },
      },
    });
  const refused = Story.rejected(
    "OrchestratorDispatchError",
    /still running background agents or commands/,
  );

  it.effect("starts nothing in the old mode until the work has ended", () => {
    let busy = true;
    const t1 = Thread.ref("strict-busy");
    return busyStory("stricter-choice-busy", () => busy)(
      Story.runningTurn(t1, "start a server"),
      Story.when(Thread.queue(t1, "run a command")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "queued:held"]),
      ...modes(t1, "full-access", "approval-required"),
      Story.when(Thread.send(t1, "from another device")),
      refused,
      Story.when(Thread.resumeQueue(t1)),
      Story.runs(t1, ["completed", "queued:held"]),
      Story.projection(t1, () => {
        busy = false;
      }),
      Story.when(Thread.resumeQueue(t1)),
      ...startsIn(t1, "run a command", "approval-required"),
      ...modes(t1, "approval-required", undefined),
    );
  });

  it.effect("is kept when it is chosen only after the turn, and can be taken back", () => {
    const t1 = Thread.ref("strict-busy-idle");
    return busyStory("stricter-choice-busy-idle", () => true)(
      Story.runningTurn(t1, "start a server"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      ...modes(t1, "full-access", "approval-required"),
      Story.when(Thread.setRuntimeMode(t1, "full-access")),
      ...modes(t1, "full-access", undefined),
      Story.when(Thread.send(t1, "second")),
      ...startsIn(t1, "second", "full-access"),
    );
  });

  it.effect("lets a wake through that only shows what the provider has done", () => {
    const t1 = Thread.ref("strict-busy-wake");
    return busyStory("stricter-choice-busy-wake", () => true)(
      Story.runningTurn(t1, "start two servers"),
      Story.when(
        Thread.queue(t1, "one server ended", {
          createdBy: "agent",
          creationSource: "provider",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
        }),
      ),
      Story.when(Thread.queue(t1, "run a command")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, /one server ended/),
      Story.runs(t1, ["completed", "running", "queued:held"]),
    );
  });

  it.effect("does not start a failed launch again in the old mode", () => {
    let busy = true;
    const t1 = Thread.ref("strict-busy-retry");
    const first = Thread.send(t1, "first");
    const launch = {
      ...first,
      build: (ctx, threadId) =>
        first.build(ctx, threadId, threadId).pipe(
          Effect.map((command) =>
            command.type === "message.dispatch"
              ? {
                  ...command,
                  dispatchMode: { type: "defer_start", workspaceStrategy: { type: "root" } },
                }
              : command,
          ),
        ),
    } as CommandBuilder;
    const preparation = (step: "fail" | "retry" | "release"): CommandBuilder => ({
      _tag: "CommandBuilder",
      label: `prepared-run.${step}`,
      threadId: t1,
      build: Effect.fn("Story.preparation")(function* (ctx, threadId) {
        const { runs } = yield* projectionOf(ctx.orchestrator, threadId);
        const target = { commandId: ctx.nextCommandId(step), threadId, runId: runs[0]!.id };
        if (step !== "fail") return { type: `prepared-run.${step}` as const, ...target };
        const failure = {
          class: "unknown",
          message: "The branch is gone.",
          code: null,
          retryable: null,
        } as const;
        return { type: "prepared-run.fail", ...target, failure };
      }),
    });
    return busyStory("stricter-choice-busy-retry", () => busy)(
      Story.when(Thread.create(t1)),
      Story.when(launch),
      Story.when(preparation("fail")),
      Story.when(Thread.send(t1, "start a server")),
      ...startsIn(t1, /start a server$/, "full-access"),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(preparation("retry")),
      refused,
      Story.runs(t1, ["failed", "completed"]),
      Story.projection(t1, () => {
        busy = false;
      }),
      Story.when(preparation("retry")),
      Story.when(preparation("release")),
      ...startsIn(t1, /first$/, "approval-required"),
      ...modes(t1, "approval-required", undefined),
    );
  });

  it.effect("starts no turn for the answer to a question asked in passing", () => {
    const t1 = Thread.ref("strict-busy-answer");
    return busyStory("stricter-choice-busy-answer", () => true)(
      Story.runningTurn(t1, "start a server"),
      Story.emit(
        Provider.userInputRequest(t1, {
          id: "ask",
          responseMode: "message",
          questions: [{ id: "port", header: "Port", question: "Which port?", options: [] }],
        }),
      ),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.respond(t1, "ask", { answers: { port: "8080" } })),
      refused,
      Story.runs(t1, ["completed"]),
    );
  });

  it.effect("passes the answer to an approval that a living session waits for", () => {
    const t1 = Thread.ref("strict-busy-approval");
    return busyStory("stricter-choice-busy-approval", () => true)(
      Story.runningTurn(t1, "clean up in the background"),
      Story.emit(Provider.approvalRequest(t1, { id: "rm", background: true })),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.respond(t1, "rm", { decision: "accept" })),
      Story.call(Provider.respondToRuntimeRequest, { threadId: t1, decision: "accept" }),
      Story.succeed(Provider.respondToRuntimeRequest),
      Story.runs(t1, ["completed"]),
      ...modes(t1, "full-access", "approval-required"),
    );
  });

  it.effect("puts a steer the turn never read into the held queue", () => {
    const t1 = Thread.ref("strict-busy-steer");
    return busyStory("stricter-choice-busy-steer", () => true)(
      Story.runningTurn(t1, "start a server"),
      Story.when(Thread.steer(t1, "also this")),
      Story.call(Provider.steerTurn, { threadId: t1, text: "also this" }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(t1, { status: "pending" })),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "queued:held"]),
      Story.projection(t1, ({ runs, messages }) => {
        const waiting = messages.find(({ id }) => id === runs.at(-1)?.userMessageId);
        assert.equal(waiting?.text, "also this");
      }),
    );
  });

  it.effect.each(["declined", "linked"] as const)(
    "records a computer as %s and starts nothing",
    (outcome) => {
      const t1 = Thread.ref(`strict-busy-${outcome}`);
      const card = (linkStatus: "pending" | "declined" | "linked"): CommandBuilder => ({
        _tag: "CommandBuilder",
        label: `link_request.record (${linkStatus})`,
        threadId: t1,
        build: Effect.fn("Story.linkRequest")(function* (ctx, threadId) {
          const run = (yield* projectionOf(ctx.orchestrator, threadId)).runs[0]!;
          return {
            type: "link_request.record",
            commandId: ctx.nextCommandId("link"),
            threadId,
            runId: run.id,
            nodeId: run.rootNodeId!,
            turnItemId: TurnItemId.make("item:link"),
            url: "https://box.example",
            reason: "To run the tests there",
            linkStatus,
            ...(linkStatus !== "pending" && {
              wake: {
                messageId: MessageId.make("message:link"),
                text: `The user's answer: ${linkStatus}`,
                notification: {
                  source: { kind: "background_task" },
                  outcome: "completed",
                  summary: linkStatus,
                },
              },
            }),
          };
        }),
      });
      return busyStory(`stricter-choice-busy-${outcome}`, () => true)(
        Story.runningTurn(t1, "start a server"),
        Story.when(card("pending")),
        Story.when(Thread.setRuntimeMode(t1, "approval-required")),
        Story.emit(Provider.turnCompleted(t1)),
        Story.when(card(outcome)),
        Story.projection(t1, ({ turnItems }) => {
          const item = turnItems.find(({ type }) => type === "link_request");
          assert.equal(item?.type === "link_request" && item.linkStatus, outcome);
        }),
        Story.runs(t1, ["completed"]),
      );
    },
  );

  /**
   * A run's end is written outside the thread's lock. `endNow` is that moment: the work has ended,
   * and the next look at the active runs still sees the last one running, every later one not.
   */
  const endingStory = (name: string, threadId: ThreadId) => {
    let busy = true;
    let looksEarly = false;
    const story = busyStory(
      name,
      () => busy,
      (store) => ({
        ...store,
        getThreadRecords: (id, fields, filter) => {
          if (!looksEarly || filter?.runStatuses?.join() !== "preparing,starting,running,waiting") {
            return store.getThreadRecords(id, fields, filter);
          }
          looksEarly = false;
          return store.getThreadRecords(id, fields).pipe(
            Effect.map((records) => ({
              ...records,
              runs: (records as unknown as Pick<OrchestrationV2ThreadProjection, "runs">).runs.map(
                (run) =>
                  run.status === "completed" ? { ...run, status: "running" as const } : run,
              ),
            })),
          );
        },
      }),
    );
    const endNow = Story.projection(threadId, () => {
      busy = false;
      looksEarly = true;
    });
    const looked = Story.projection(threadId, () => assert.isFalse(looksEarly));
    return { story, endNow, looked };
  };

  it.effect("starts no message in the old mode when the turn ends as it is sent", () => {
    const t1 = Thread.ref("strict-ending-send");
    const { story, endNow, looked } = endingStory("stricter-choice-ending-send", t1);
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      endNow,
      Story.when(Thread.send(t1, "second")),
      looked,
      ...startsIn(t1, "second", "approval-required"),
      ...modes(t1, "approval-required", undefined),
    );
  });

  it.effect("starts nothing queued in the old mode when the turn ends meanwhile", () => {
    const t1 = Thread.ref("strict-ending-queue");
    const { story, endNow, looked } = endingStory("stricter-choice-ending-queue", t1);
    return story(
      Story.runningTurn(t1, "first"),
      Story.when(Thread.queue(t1, "second")),
      Story.when(Thread.setRuntimeMode(t1, "approval-required")),
      Story.emit(Provider.turnCompleted(t1)),
      endNow,
      Story.when(Thread.resumeQueue(t1)),
      looked,
      Story.runs(t1, ["completed", "queued"]),
      // The end of the turn starts the queue, as after every turn.
      Story.resumeQueuedRuns(),
      ...startsIn(t1, "second", "approval-required"),
    );
  });
});
