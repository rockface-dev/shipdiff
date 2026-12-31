import type * as Cause from "effect/Cause";

import { isEnvironmentRpcUnavailable, squashAtomCommandFailure } from "./runtime.ts";

type Failed = { readonly cause: Cause.Cause<unknown> };

/** 0 for a refusal, 1 for a command that never left, 2 for a lost reply. */
function kindOf(result: Failed): number {
  const error = squashAtomCommandFailure(result);
  if (!isEnvironmentRpcUnavailable(error)) return 0;
  return error.outcomeUnknown === true ? 2 : 1;
}

/** Whether a command may have worked although it failed: its reply was lost. */
export const isLostReply = (result: Failed): boolean => kindOf(result) === 2;

/** The failure of several to tell about: the first one of the lowest kind. */
export const failureToTell = <F extends Failed>(first: F | null, next: F): F =>
  first === null || kindOf(next) < kindOf(first) ? next : first;

/**
 * The title and text of an alert about a failed command. One whose reply was lost may have worked,
 * so its text stands alone, without the title that says it failed.
 */
export function failureAlert(
  result: Failed,
  title: string,
  text: string,
): [title: string, text: string] {
  return isLostReply(result) ? [text, ""] : [title, text];
}
