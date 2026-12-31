import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

/**
 * A computer whose clock is right enough to sign a publish is less than this ahead. Its date stays:
 * a phone knows a state by its date, and is not alerted twice. A state further ahead gets a new date
 * each time it is sent, so for that one a phone may ring again.
 */
const AHEAD_AT_MOST = { minutes: 5 } as const;

/**
 * The date of a thread's last change is any text the computer sends. A card's `stale-date`, the end
 * of the row and its clean-up all follow it, so a date far ahead would show the thread as waiting
 * for years, and one that is no date would keep the row for good. Both become the relay's time.
 * A date in the past stays, in the one form that the clean-up can compare.
 */
export const withPlausibleDate = (
  state: RelayAgentActivityState | null,
  now: DateTime.Utc,
): RelayAgentActivityState | null => {
  if (state === null) return null;
  const date = DateTime.make(state.updatedAt).pipe(
    Option.filter((said) => DateTime.isLessThanOrEqualTo(said, DateTime.add(now, AHEAD_AT_MOST))),
    Option.getOrElse(() => now),
  );
  return { ...state, updatedAt: DateTime.formatIso(date) };
};
