import type { GitActionProgressEvent } from "@t3tools/contracts/git";
import { type M, msg } from "gt-i18n";
import * as Cause from "effect/Cause";

// Beside the error, which reaches the clients as the server made it.
const lastDone = new WeakMap<object, "commit" | "push">();

/** Notes what a Git action had done before it failed with `error`. */
export function noteDoneSteps(error: unknown, event: GitActionProgressEvent | null): void {
  if (typeof error !== "object" || error === null || event?.kind !== "action_failed") return;
  const last = event.done?.at(-1);
  if (event.phase === "push" && last === "commit") lastDone.set(error, last);
  if (event.phase === "pr" && last === "push") lastDone.set(error, last);
}

/** The title for a failed Git action that had done a part of its work, else null. */
export function gitActionDoneTitle(
  result: { readonly cause: Cause.Cause<unknown> },
  resolve: M,
): string | null {
  const error = Cause.squash(result.cause);
  const last = typeof error === "object" && error !== null ? lastDone.get(error) : undefined;
  if (last === "commit") return resolve(msg("Committed, but the push failed"));
  if (last === "push") return resolve(msg("Pushed, but the last step failed"));
  return null;
}
