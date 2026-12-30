import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isEnvironmentRpcUnavailable } from "@t3tools/client-runtime/state/runtime";
import type { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";

import { useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";

/**
 * A rewind whose reply got lost may have been done: the server writes the id of each rewind it
 * takes into the thread. Call this before the rewind is sent and hand its failure to the result.
 * That rethrows an answer; without one it calls `onLost` and resolves once the turns are gone.
 */
export function awaitLostRewind(input: {
  readonly threadRef: ScopedThreadRef;
  readonly turnCount: number;
  readonly requestId: CommandId;
  readonly onLost: (error: unknown) => void;
}): (error: unknown) => Promise<ReadonlyArray<string>> {
  const { requestId, threadRef } = input;
  const threadKey = scopedThreadKey(threadRef);
  const threadAtom = environmentThreadDetails.stateAtom(threadRef);
  const read = () => {
    const state = appAtomRegistry.get(threadAtom);
    return { status: state.status, projection: Option.getOrNull(state.data) };
  };
  const before = read().projection;
  // The server rolls back every settled turn after the target in one commit.
  const goingRunIds = new Set(
    before?.runs
      .filter(
        (run) =>
          run.ordinal > input.turnCount && run.status !== "queued" && run.status !== "rolled_back",
      )
      .map((run) => run.id),
  );

  return async (error) => {
    const now = read();
    const unanswered = isEnvironmentRpcUnavailable(error)
      ? error.outcomeUnknown === true
      : // The wait for a rewind that was taken ran out, for example because the connection is away.
        now.status !== "live" || now.projection?.thread.rollbackRequestId === requestId;
    if (!unanswered) throw error;
    input.onLost(error);

    return new Promise((resolve, reject) => {
      let taken = false;
      const unsubscribes: Array<() => void> = [];
      const stop = () => unsubscribes.forEach((unsubscribe) => unsubscribe());
      const inspect = () => {
        const projection = read().projection;
        if (projection === null) return;
        const { rollbackFailure, rollbackRequestId, rollbackUnrestored } = projection.thread;
        if (rollbackRequestId !== requestId) {
          // A newer rewind took over. Before this one shows, another id may be an older one that
          // the thread is still catching up with.
          if (taken) stop();
          return;
        }
        taken = true;
        // Another press is being prepared. Its own rewind takes over once the server has it.
        if (useComposerDraftStore.getState().rewindingThreadKeys.has(threadKey)) return;
        if (rollbackFailure?.requestId === requestId) {
          stop();
          reject(new Error(rollbackFailure.message));
        } else if (
          !projection.runs.some((run) => goingRunIds.has(run.id) && run.status !== "rolled_back")
        ) {
          stop();
          resolve(
            rollbackUnrestored?.requestId === requestId ? rollbackUnrestored.repositories : [],
          );
        }
      };
      unsubscribes.push(
        appAtomRegistry.subscribe(threadAtom, inspect),
        useComposerDraftStore.subscribe(inspect),
      );
      inspect();
    });
  };
}
