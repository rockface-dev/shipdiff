import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as EventSink from "./EventSink.ts";

/** Says in the thread that its new worktree lacks a submodule: the card that says so goes. */
export const recordMissingSubmodules = Effect.fn("submoduleNotice.recordMissingSubmodules")(
  function* (
    eventSink: EventSink.EventSinkV2["Service"],
    ids: IdAllocator.IdAllocatorV2["Service"],
    { threadId, runId }: { readonly threadId: ThreadId; readonly runId: RunId },
  ) {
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
            id: ids.derive.runSignalTurnItem({ runId, signal: "submodules-missing" }),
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
            title: "Submodules incomplete",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "system_notice",
            level: "warning",
            message:
              "Not every submodule could be fetched, so some of their folders in this worktree can be empty. To try again, run git submodule update --init there.",
          },
        },
      ],
    });
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not record that a worktree lacks a submodule", { cause }),
  ),
);
