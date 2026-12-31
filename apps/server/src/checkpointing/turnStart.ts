import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type { CheckpointStore } from "./CheckpointStore.ts";

/** Look and snapshot together get no longer than this. Without one the message goes out as well. */
const BUDGET = "5 seconds";
/** How long a folder is left alone in which even the look for changes took that long. */
const REST_MS = 10 * 60_000;

/** The folder as the run with this ordinal found it. Storage cleanup knows the name. */
export const turnStartRef = (checkpointRef: CheckpointRef, runOrdinal: number) =>
  CheckpointRef.make(checkpointRef.replace(/\d*$/, `${runOrdinal}-start`));

/**
 * Notes in a turn's checkpoint that the folder was also kept as its message found it. Without the
 * note a client says, before it restores files, that edits from before the message can go as well.
 * So does it after a restart of the server in the turn, which forgets what was kept.
 */
export const noteStartSaved = <
  C extends { readonly ref: CheckpointRef; readonly appRunOrdinal: number | null },
>(
  startsSaved: ReadonlySet<CheckpointRef>,
  checkpoint: C,
) =>
  checkpoint.appRunOrdinal !== null &&
  startsSaved.has(turnStartRef(checkpoint.ref, checkpoint.appRunOrdinal))
    ? { ...checkpoint, startSaved: true as const }
    : checkpoint;

/**
 * A checkpoint is taken when a turn ends, so what the user does before the next message is in
 * none. This keeps the folder as the run finds it. No other run ever gets the same ordinal.
 */
export const makeCaptureTurnStart = (
  store: CheckpointStore["Service"],
  startsSaved = new Set<CheckpointRef>(),
) => {
  const restsUntil = new Map<string, number>();
  return (input: {
    readonly cwd: string;
    /** The run's baseline. An unchanged folder only gives it a second name. */
    readonly checkpointRef: CheckpointRef;
    readonly runOrdinal: number;
    readonly excludePaths: ReadonlyArray<string> | undefined;
  }) =>
    Effect.suspend(() => {
      const { cwd, checkpointRef, excludePaths } = input;
      const startRef = turnStartRef(checkpointRef, input.runOrdinal);
      const folder = { cwd, ...(excludePaths === undefined ? {} : { excludePaths }) };
      let looking = false;
      return Effect.gen(function* () {
        if ((yield* Clock.currentTimeMillis) < (restsUntil.get(cwd) ?? 0)) return false;
        // The run is started again: what it found the first time counts.
        if (yield* store.hasCheckpointRef({ cwd, checkpointRef: startRef })) return true;
        looking = true;
        const unchanged = yield* store.copyCheckpointRefIfUnchanged({
          ...folder,
          fromCheckpointRef: checkpointRef,
          toCheckpointRef: startRef,
        });
        looking = false;
        if (unchanged) return true;
        yield* store.captureCheckpoint({ ...folder, checkpointRef: startRef }).pipe(
          // Cut off, it can lack a submodule's part.
          Effect.onError(() =>
            Effect.ignore(store.deleteCheckpointRefs({ cwd, checkpointRefs: [startRef] })),
          ),
        );
        return true;
      }).pipe(
        Effect.tap((saved) => Effect.sync(() => saved && startsSaved.add(startRef))),
        Effect.timeout(BUDGET),
        // Many changes only hold up one message: the checkpoint after its turn takes them in.
        Effect.tapErrorTag("TimeoutError", () =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            if (looking) restsUntil.set(cwd, now + REST_MS);
          }),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("The turn starts without a snapshot of edits made before it", {
            cwd,
            cause,
          }),
        ),
      );
    }).pipe(Effect.withSpan("captureTurnStart"));
};
