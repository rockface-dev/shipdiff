import type {
  RelayAgentActivityAggregateState,
  RelayAgentAwarenessPhase,
} from "@t3tools/contracts/relay";

import { staleDateSeconds } from "./ApnsClient.ts";

// How long Apple may keep a message for a phone it cannot reach. Without a date it is up to 30 days,
// and a phone that was off then rings for something long over.
// An agent stands still until its question is answered, so a flight mode must not lose it.
const QUESTION_SECONDS = 60 * 60;
// Nobody waits for these, and the relay itself calls them old after two minutes.
const RESULT_SECONDS = 15 * 60;
// iOS ends every Live Activity by itself after eight hours.
const CARD_LIFETIME_SECONDS = 8 * 60 * 60;
// A stale date follows the clock of a computer. Apple refuses a date it cannot use, as our mistake.
const LONGEST_SECONDS = 24 * 60 * 60;

const isQuestion = (phase: RelayAgentAwarenessPhase | undefined): boolean =>
  phase === "waiting_for_input" || phase === "waiting_for_approval";

const ringsFor = (question: boolean): number => (question ? QUESTION_SECONDS : RESULT_SECONDS);

// The job's ID is the same on every try, so Apple can tell a repeated message from a new one.
export function notificationHeaders(
  job: {
    readonly sourceJobId: string;
    readonly notification: { readonly phase?: RelayAgentAwarenessPhase | undefined };
  },
  nowSeconds: number,
) {
  const until = nowSeconds + ringsFor(isQuestion(job.notification.phase));
  return {
    "apns-id": job.sourceJobId,
    "apns-collapse-id": job.sourceJobId,
    "apns-expiration": String(until),
  };
}

export function cardHeaders(
  job: {
    readonly sourceJobId: string;
    readonly kind: "live_activity_update" | "live_activity_end";
    readonly aggregate: RelayAgentActivityAggregateState | null;
    readonly alert: unknown;
  },
  nowSeconds: number,
) {
  const { aggregate } = job;
  const until = job.alert
    ? nowSeconds + ringsFor(aggregate?.activities.some((row) => isQuestion(row.phase)) === true)
    : job.kind === "live_activity_end" || aggregate === null
      ? nowSeconds + CARD_LIFETIME_SECONDS
      : Math.min(staleDateSeconds(aggregate, nowSeconds), nowSeconds + LONGEST_SECONDS);
  return { "apns-id": job.sourceJobId, "apns-expiration": String(until) };
}
