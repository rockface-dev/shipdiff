import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ServerSettingsService } from "../serverSettings.ts";
import { isNativeMaintenanceCommand } from "./CommandPolicy.ts";
import type { EffectOutboxV2Shape } from "./EffectOutbox.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import {
  cancelledBeforeStart,
  continuationFailedBeforePrompt,
  isRestartContinuationSource,
  isRestartNoteSource,
  latestStartedRun,
  restartContinuationBlockReason,
  restartContinuationNote,
} from "./RestartBackgroundNote.ts";
import { restartStopRequested } from "./RestartContinuation.ts";
import { MAX_CONTINUATION_CHAIN } from "./restartLane.ts";

export const CUT_TURN_NOTE =
  "Note: A restart of the server cut your previous turn short, and the message below came before you could go on with it. Go on with that work as well. A command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

/**
 * What a message nobody typed says besides its own text when it reaches a thread whose cut turn
 * waits to go on. Its turn is the newer one, so the restart job makes none, and without this note
 * the agent would never hear of the work it left. "" when `continueRestartedRun` would skip that
 * work too, and when this cannot be read: the message matters more.
 */
export const restartCutTurnNote = Effect.fn("RestartCutTurnNote.restartCutTurnNote")(
  function* (input: {
    readonly run: OrchestrationV2Run;
    readonly message: Pick<OrchestrationV2ConversationMessage, "createdBy" | "scheduledTaskId">;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "providerTurns" | "attempts"
    >;
    readonly outbox: Pick<EffectOutboxV2Shape, "get">;
    readonly projections: Pick<ProjectionStoreV2Shape, "getThreadRecords">;
    readonly settings: Pick<ServerSettingsService["Service"], "getSettings">;
  }) {
    const { run, message, projection } = input;
    const { thread, providerTurns } = projection;
    if (
      (message.createdBy === "user" && message.scheduledTaskId === undefined) ||
      run.restartContinuationOfRunId !== undefined ||
      run.manualContinuationOfRunId !== undefined
    )
      return "";
    const others = projection.runs.filter((other) => other.id !== run.id);
    const cut = latestStartedRun(others, run.providerThreadId);
    if (
      cut === undefined ||
      !(
        isRestartContinuationSource(cut, providerTurns) ||
        continuationFailedBeforePrompt(cut, providerTurns)
      ) ||
      // A turn that had ended and only lost its background work has a note of its own.
      restartContinuationNote(cut, projection.runs, providerTurns, projection.attempts).settled ||
      thread.providerInstanceId !== cut.providerInstanceId ||
      others.some(
        (other) =>
          other.id !== cut.id &&
          other.status !== "queued" &&
          !cancelledBeforeStart(other) &&
          runRanAfter(other, cut),
      )
    )
      return "";
    const settings = resolveProjectSettings(yield* input.settings.getSettings, thread.projectId);
    if (!settings.settings.continueThreadsAfterServerUpdate) return "";
    const job = Option.getOrUndefined(
      yield* input.outbox.get(`effect:restart-continuation:${cut.id}`),
    );
    if (
      job?.request.type !== "provider-runtime.continue" ||
      job.status === "cancelled" ||
      (job.request.processLossCount ?? 0) > MAX_CONTINUATION_CHAIN ||
      // It ended before this message came, so it had another reason not to go on.
      (job.completedAt !== null && job.completedAt < DateTime.formatIso(run.requestedAt))
    )
      return "";
    const records = yield* input.projections.getThreadRecords(
      thread.id,
      ["runtimeRequests", "turnItems", "messages"],
      {
        turnItemRunIds: [cut.id],
        turnItemTypes: ["secret_request"],
        messageIds: [cut.userMessageId],
      },
    );
    if (records.messages.some(isNativeMaintenanceCommand)) return "";
    const now = yield* DateTime.now;
    if (
      restartContinuationBlockReason(
        { ...records, thread, providerTurns },
        cut,
        now,
        isRestartNoteSource(cut, providerTurns),
      ) !== undefined ||
      (yield* restartStopRequested(input.projections.getThreadRecords, thread, cut))
    )
      return "";
    return CUT_TURN_NOTE;
  },
  (effect, { run }) =>
    effect.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("Could not tell the agent about a turn that a restart cut", {
            runId: run.id,
            cause,
          }).pipe(Effect.as("")),
      ),
    ),
);
