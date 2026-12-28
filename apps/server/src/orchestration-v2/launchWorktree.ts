import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { CommandReceiptStoreV2Shape } from "./CommandReceiptStore.ts";

const COMMAND_TYPE = "launch-worktree";
const INTERRUPTED = "Workspace preparation interrupted.";

const receiptId = (threadId: ThreadId) => CommandId.make(`${COMMAND_TYPE}:${threadId}`);

// A receipt outlives event pruning, and builds without this module never look it up.
const record = Effect.fnUntraced(function* (
  receipts: CommandReceiptStoreV2Shape,
  threadId: ThreadId,
  missing: string | null,
) {
  yield* receipts.upsert({
    commandId: receiptId(threadId),
    threadId,
    commandType: COMMAND_TYPE,
    acceptedAt: yield* DateTime.now,
    resultSequence: 0,
    status: missing === null ? "accepted" : "rejected",
    error: missing,
  });
});

/** Counts the worktree of a launch without a message as missing until its setup succeeds. */
export const expectLaunchWorktree = (receipts: CommandReceiptStoreV2Shape, threadId: ThreadId) =>
  record(receipts, threadId, INTERRUPTED);

/** Why the worktree of a launch without a message is missing; null when none is. */
export const missingLaunchWorktree = (receipts: CommandReceiptStoreV2Shape, threadId: ThreadId) =>
  receipts
    .getByCommandId(receiptId(threadId))
    .pipe(
      Effect.map((receipt) =>
        Option.isSome(receipt) && receipt.value.status === "rejected"
          ? (receipt.value.error ?? INTERRUPTED)
          : null,
      ),
    );

/** The thread has its worktree, or somebody chose another workspace for it. */
export const forgetLaunchWorktree = (receipts: CommandReceiptStoreV2Shape, threadId: ThreadId) =>
  missingLaunchWorktree(receipts, threadId).pipe(
    Effect.flatMap((missing) =>
      missing === null ? Effect.void : record(receipts, threadId, null),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to forget a missing launch worktree", { threadId, cause }),
    ),
  );

/**
 * No run carries the outcome of a launch without a message. The worktree counts as missing from
 * before the setup starts, so a server that dies during it still refuses the first message.
 */
export const rememberLaunchWorktree =
  (
    receipts: CommandReceiptStoreV2Shape,
    threadId: ThreadId,
    failureDetail: (error: unknown) => string,
  ) =>
  <A, E, R>(prepare: Effect.Effect<A, E, R>) =>
    expectLaunchWorktree(receipts, threadId).pipe(
      Effect.andThen(prepare),
      Effect.onError((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : record(receipts, threadId, failureDetail(Cause.squash(cause))).pipe(
              Effect.catchCause((writeCause) =>
                Effect.logWarning("Failed to record why a launch worktree is missing", {
                  threadId,
                  cause: writeCause,
                }),
              ),
            ),
      ),
      Effect.tap(() => forgetLaunchWorktree(receipts, threadId)),
    );
