import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as EventSink from "./EventSink.ts";

/** A Git ref as a person reads it. */
export const shownRef = (ref: string) =>
  ref === "HEAD"
    ? "the checked-out commit"
    : ref.replace(
        /^refs\/remotes\/(.+)\/HEAD$|^refs\/(?:heads|remotes)\//,
        (_prefix, remote?: string) =>
          remote === undefined ? "" : `the default branch of ${remote}`,
      );

/** Writes a lasting warning into the thread, once for each run and signal. */
export const recordNotice = Effect.fnUntraced(function* (
  eventSink: EventSink.EventSinkV2["Service"],
  ids: IdAllocator.IdAllocatorV2["Service"],
  notice: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly signal: string;
    readonly title: string;
    readonly message: string;
  },
) {
  const { threadId, runId, signal, title, message } = notice;
  const now = yield* DateTime.now;
  yield* eventSink.write({
    events: [
      {
        id: yield* ids.allocate.event({ threadId }),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: ids.derive.runSignalTurnItem({ runId, signal }),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          // EventSink allocates the real position, after the run's existing items.
          ordinal: 0,
          status: "completed",
          title,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "system_notice",
          level: "warning",
          message,
        },
      },
    ],
  });
});

/** Says in the thread that its worktree starts from another commit than the one asked for. */
export const recordBaseFallback = Effect.fn("launchBaseNotice.recordBaseFallback")(
  function* (
    eventSink: EventSink.EventSinkV2["Service"],
    ids: IdAllocator.IdAllocatorV2["Service"],
    launch: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly requested: string;
      readonly used: string;
    },
  ) {
    const { threadId, runId, requested, used } = launch;
    yield* recordNotice(eventSink, ids, {
      threadId,
      runId,
      signal: "base-fallback",
      title: "Base branch not found",
      message: `Base branch ${requested} was not found in the project folder, so its worktree starts from ${shownRef(used)}.`,
    });
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not record that a worktree starts from another base", { cause }),
  ),
);
