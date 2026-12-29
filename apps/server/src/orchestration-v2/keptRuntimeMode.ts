import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isActiveRun } from "./CommandPolicy.ts";
import { isBufferedProviderNotification } from "./NotificationMailbox.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import { BACKGROUND_WORK_REFUSALS } from "./UserFacingErrors.ts";

export function withoutKeptRuntimeMode(thread: OrchestrationV2AppThread): OrchestrationV2AppThread {
  const { nextRuntimeMode: _nextRuntimeMode, ...rest } = thread;
  return rest;
}

/**
 * Whether the turn to join has a wider mode than the one last chosen for its thread, so that no
 * text sent since may join it. A restart of the turn takes the thread's own mode, but not a kept one.
 */
export function turnLacksChosenMode(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "attempts">,
  join: { readonly type: "steer_active" | "restart_active"; readonly targetRunId: RunId },
): boolean {
  const { thread, runs, attempts } = projection;
  const run = runs.find((candidate) => candidate.id === join.targetRunId);
  if (run === undefined || !isActiveRun(run)) return false;
  if (thread.nextRuntimeMode !== undefined) return true;
  const started = attempts.find((attempt) => attempt.id === run.activeAttemptId)?.startedModes;
  return (
    join.type === "steer_active" &&
    started !== undefined &&
    isRuntimeModeAbove(started.runtimeMode, thread.runtimeMode)
  );
}

/** The thread after a mode its session cannot take now, or undefined when that stays refused. */
export function keepRuntimeMode(
  thread: OrchestrationV2AppThread,
  chosen: RuntimeMode,
  refusal: { readonly cause?: unknown },
): OrchestrationV2AppThread | undefined {
  const { cause } = refusal;
  const busy =
    cause === BACKGROUND_WORK_REFUSALS.sessionChange ||
    (typeof cause === "string" &&
      cause.endsWith("Stop the current turn to change the runtime mode."));
  // Kept is only what is not above the mode the thread has: applied later, it cannot widen it.
  if (
    !busy ||
    isProviderNativeSubagentThread(thread) ||
    isRuntimeModeAbove(chosen, thread.runtimeMode)
  ) {
    return undefined;
  }
  // Back to the thread's own mode: the last choice counts, so nothing stricter is left to come.
  const own = withoutKeptRuntimeMode(thread);
  return chosen === thread.runtimeMode ? own : { ...own, nextRuntimeMode: chosen };
}

/** Gives a thread the mode kept for it before anything new starts. Call it under its lock. */
export function makeKeptRuntimeModes<WriteError, SetError>(input: {
  readonly projections: Pick<
    ProjectionStoreV2Shape,
    "findThread" | "getMessagesById" | "getThreadRecords"
  >;
  readonly write: (
    events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
  ) => Effect.Effect<void, WriteError>;
  /** The ordinary change of the mode, with all that it does to the thread's session. */
  readonly set: (threadId: ThreadId, runtimeMode: RuntimeMode) => Effect.Effect<unknown, SetError>;
}) {
  const { projections } = input;
  const applying = new Set<ThreadId>();

  /** False when the thread still lacks its kept mode, so that nothing may start in the old one. */
  const apply = Effect.fn("KeptRuntimeMode.apply")(
    function* (threadId: ThreadId) {
      const thread = yield* projections.findThread(threadId);
      const kept = thread?.nextRuntimeMode;
      if (
        !thread ||
        kept === undefined ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null
      ) {
        return true;
      }
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["preparing", "starting", "running", "waiting"],
      });
      if (runs.some(isActiveRun)) return true;
      if (isRuntimeModeAbove(kept, thread.runtimeMode)) {
        // However it came to stand there, a kept mode never widens the thread's own.
        const now = yield* DateTime.now;
        yield* input.write([
          {
            type: "thread.runtime-mode-updated",
            threadId,
            occurredAt: now,
            payload: { ...withoutKeptRuntimeMode(thread), updatedAt: now },
          },
        ]);
        return true;
      }
      applying.add(threadId);
      yield* input
        .set(threadId, kept)
        .pipe(Effect.ensuring(Effect.sync(() => applying.delete(threadId))));
      return true;
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logInfo("A kept access mode cannot be applied yet", { threadId, cause }).pipe(
            Effect.as(false),
          ),
        ),
      ),
  );

  return {
    apply,

    /**
     * Plans a command so that it starts no run in the old mode, else fails with the refusal. The
     * end of a run is written outside the lock, so `apply` can still find the run active that the
     * planner finds ended: only the plan itself tells whether something starts.
     */
    plan: Effect.fn("KeptRuntimeMode.plan")(function* <
      Plan extends { readonly events: ReadonlyArray<OrchestrationV2DomainEvent> },
      PlanError,
      Refusal,
    >(
      command: OrchestrationV2ServerCommand,
      options: {
        readonly planOnce: Effect.Effect<Plan, PlanError>;
        /** What can be recorded without a start, where the rest of the command already happened. */
        readonly startless?: Effect.Effect<Plan, PlanError> | undefined;
        readonly refusal: Refusal;
      },
    ) {
      const { planOnce, startless, refusal } = options;
      const lackingKeptMode = Effect.fnUntraced(function* (plan: Plan) {
        // The provider has already produced what this wake shows.
        if (command.type === "message.dispatch" && isBufferedProviderNotification(command)) return;
        const start = plan.events.find(
          (event) =>
            (event.type === "run.created" && event.payload.status !== "queued") ||
            // A failed launch that is retried starts its old run again. Other runs may have followed.
            (command.type === "prepared-run.retry" &&
              event.type === "run.updated" &&
              event.payload.status === "preparing"),
        );
        if (start === undefined) return;
        const thread = yield* projections
          .findThread(start.threadId)
          .pipe(Effect.mapError(() => refusal));
        return thread?.nextRuntimeMode === undefined ? undefined : thread.id;
      });

      const planned = yield* planOnce;
      const threadId = yield* lackingKeptMode(planned);
      if (threadId === undefined) return planned;
      if (yield* apply(threadId)) {
        const again = yield* planOnce;
        if ((yield* lackingKeptMode(again)) === undefined) return again;
      }
      return yield* startless ?? Effect.fail(refusal);
    }),

    /** Keeps a choice the thread's session refused, where it is stricter; else it stays refused. */
    keep: Effect.fn("KeptRuntimeMode.keep")(function* <
      Refusal extends { readonly cause?: unknown },
      EmitError,
    >(
      command: { readonly threadId: ThreadId; readonly runtimeMode: RuntimeMode },
      refusal: Refusal,
      emit: (event: Omit<OrchestrationV2DomainEvent, "id">) => Effect.Effect<unknown, EmitError>,
    ) {
      const { threadId } = command;
      // A kept mode that is refused again is still kept.
      const thread = applying.has(threadId)
        ? null
        : yield* projections.findThread(threadId).pipe(Effect.mapError(() => refusal));
      const kept = thread && keepRuntimeMode(thread, command.runtimeMode, refusal);
      if (!kept) return yield* Effect.fail(refusal);
      const now = yield* DateTime.now;
      yield* emit({
        type: "thread.runtime-mode-updated",
        threadId,
        occurredAt: now,
        payload: { ...kept, updatedAt: now },
      });
    }),

    /** Messages that waited to join a turn wait for turns of their own, each in its place. */
    stopWaiting: Effect.fn("KeptRuntimeMode.stopWaiting")(function* (
      threadId: ThreadId,
      waiting: ReadonlyArray<OrchestrationV2Run>,
    ) {
      if (waiting.length === 0) return;
      const now = yield* DateTime.now;
      yield* input.write(
        waiting.map(({ steerWhenReadyRunId: _steerWhenReadyRunId, ...run }) => ({
          type: "run.updated" as const,
          threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: run,
        })),
      );
    }),

    /** Holds the queue for a person. True when a wake is left that only shows finished output. */
    hold: Effect.fn("KeptRuntimeMode.hold")(
      function* (threadId: ThreadId) {
        const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
          runStatuses: ["queued"],
        });
        const waiting = runs.filter((run) => run.status === "queued" && run.queueHeld !== true);
        if (waiting.length === 0) return false;
        const messages = yield* projections.getMessagesById(
          threadId,
          waiting.map((run) => run.userMessageId),
        );
        const held = waiting.filter((run) => {
          const message = messages.get(run.userMessageId);
          return message === undefined || !isBufferedProviderNotification(message);
        });
        const now = yield* DateTime.now;
        yield* input.write(
          held.map((run) => ({
            type: "run.updated" as const,
            threadId,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...run, queueHeld: true },
          })),
        );
        return held.length < waiting.length;
      },
      (effect, threadId) =>
        effect.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Failed to hold the queue for a kept access mode", {
              threadId,
              cause,
            }).pipe(Effect.as(false)),
          ),
        ),
    ),
  };
}
