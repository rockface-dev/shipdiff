import type { EventId, RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  RESTART_GIVEN_UP_NOTICE,
  RESTART_GOES_ON_NOTICE,
  idleCompactionOf,
  isCompactionCommandMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isNativeMaintenanceCommand } from "./CommandPolicy.ts";
import type { EffectOutboxV2Shape, PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import type { ProjectionRuntimeRecoveryState, ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import { isRestartContinuationSource, neverStarted } from "./RestartBackgroundNote.ts";
import { restartStopRequested } from "./RestartContinuation.ts";
import { MAX_CONTINUATION_CHAIN } from "./restartLane.ts";

const latestRun = (runs: ReadonlyArray<OrchestrationV2Run>) =>
  runs
    .filter((run) => run.status !== "queued" && !neverStarted(run))
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || runRanAfter(run, latest) ? run : latest),
      undefined,
    );

interface NoticeInput<E> {
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
  readonly projection: Pick<ProjectionRuntimeRecoveryState, "thread" | "runs" | "providerTurns">;
  readonly outbox: Pick<EffectOutboxV2Shape, "get">;
  readonly projections: Pick<ProjectionStoreV2Shape, "getThreadRecords" | "getMessagesById">;
  readonly noticeId: (runId: RunId) => TurnItemId;
  readonly allocateEventId: () => Effect.Effect<EventId, E>;
  readonly now: DateTime.Utc;
}

const addNotice = Effect.fn("RestartNotice.addNotice")(function* <E>(input: NoticeInput<E>) {
  const { events, projection, projections } = input;
  const { thread } = projection;
  const run = latestRun(projection.runs);
  if (run === undefined || events.length === 0) return events;
  // A normal stop wrote the job before this pass, and the first job written is the one that runs.
  const id = `effect:restart-continuation:${run.id}`;
  const written = Option.getOrUndefined(yield* input.outbox.get(id));
  const request =
    written === undefined
      ? input.effects.find((effect) => effect.id === id)?.request
      : written.status === "pending" || written.status === "running"
        ? written.request
        : undefined;
  if (request?.type !== "provider-runtime.continue") return events;
  const lost = events.findLast(
    (event) => event.type === "run.background-work-cancelled" && event.payload.runId === run.id,
  );
  const source = lost?.type === "run.background-work-cancelled" ? { ...run, ...lost.payload } : run;
  // A stop that closed the session in order lost no work, so a finished turn has nothing to go on.
  if (run.status === "completed" && !isRestartContinuationSource(source, projection.providerTurns))
    return events;
  if (yield* restartStopRequested(projections.getThreadRecords, thread, run)) return events;
  const message = (yield* projections.getMessagesById(thread.id, [run.userMessageId])).get(
    run.userMessageId,
  );
  if (
    message !== undefined &&
    isNativeMaintenanceCommand(message) &&
    (!isCompactionCommandMessage(message) || idleCompactionOf(message) === "beforeCacheExpires")
  )
    return events;
  const text =
    (request.processLossCount ?? 0) > MAX_CONTINUATION_CHAIN
      ? RESTART_GIVEN_UP_NOTICE
      : RESTART_GOES_ON_NOTICE;
  const noticeId = input.noticeId(run.id);
  let found = false;
  const told = events.map((event): OrchestrationV2DomainEvent => {
    if (
      event.type !== "turn-item.updated" ||
      event.payload.id !== noticeId ||
      event.payload.type !== "system_notice"
    )
      return event;
    found = true;
    return { ...event, payload: { ...event.payload, message: text } };
  });
  // A finished turn whose background work was cut has no notice of its own yet.
  if (found || run.status !== "completed") return told;
  return [
    ...told,
    {
      id: yield* input.allocateEventId(),
      type: "turn-item.updated",
      threadId: thread.id,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: input.now,
      payload: {
        id: noticeId,
        type: "system_notice",
        threadId: thread.id,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: "Server restarted",
        message: text,
        startedAt: input.now,
        completedAt: input.now,
        updatedAt: input.now,
      },
    } satisfies OrchestrationV2DomainEvent,
  ];
});

/**
 * The events of a thread's recovery, with the notice saying that the thread goes on by itself, or
 * that it was given up. The notice stays as it was when neither is certain.
 */
export const withRestartNotice = <E>(input: NoticeInput<E>) =>
  addNotice(input).pipe(
    // Recovery matters more than its words: a thread is recovered with the old notice then.
    Effect.catch((cause) =>
      Effect.logWarning("Could not tell what a thread does after a restart", {
        threadId: input.projection.thread.id,
        cause,
      }).pipe(Effect.as(input.events)),
    ),
  );
