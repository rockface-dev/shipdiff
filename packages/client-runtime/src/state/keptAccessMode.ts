import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** The mode last chosen for a started thread: the one kept for its next message, else its own. */
export const chosenRuntimeMode = (thread: {
  readonly runtimeMode: RuntimeMode;
  readonly nextRuntimeMode?: RuntimeMode | undefined;
}): RuntimeMode => thread.nextRuntimeMode ?? thread.runtimeMode;

/**
 * Whether a mode captured with a message still has to be set. Beside a kept choice only a stricter
 * one has: the capture can be older than that choice, which it must not take back.
 */
export const changesRuntimeMode = (
  thread: Parameters<typeof chosenRuntimeMode>[0],
  captured: RuntimeMode,
): boolean =>
  thread.nextRuntimeMode === undefined
    ? captured !== thread.runtimeMode
    : isRuntimeModeAbove(thread.nextRuntimeMode, captured);

/** Whether `shown` is stricter than what the started thread has, so its turn does not have it. */
export const isRuntimeModeAhead = (
  thread: { readonly runtimeMode: RuntimeMode } | null | undefined,
  shown: RuntimeMode,
): boolean => thread != null && isRuntimeModeAbove(thread.runtimeMode, shown);

/** Says of the shown mode that it holds only from the next message on. */
export const labelRuntimeModeAhead = <
  Option extends { readonly mode: RuntimeMode; readonly label: string },
>(
  options: ReadonlyArray<Option>,
  shown: RuntimeMode,
  resolve: M = mSource,
): ReadonlyArray<Option> =>
  options.map((option) =>
    option.mode === shown
      ? {
          ...option,
          label: resolve(msg`${{ mode: resolve(option.label) }} from your next message`),
        }
      : option,
  );
