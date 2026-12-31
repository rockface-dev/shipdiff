import type { RelayDeliveryResult } from "@t3tools/contracts/relay";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ApnsCredentials } from "../Config.ts";
import type { ApnsDeliveryResult, ApnsError } from "./ApnsClient.ts";
import type { ApnsDeliveryError } from "./ApnsDeliveries.ts";
import type { ApnsDeliveryJobExpired, ApnsNotificationPayload } from "./apnsDeliveryJobs.ts";
import { JOB_EXPIRED } from "./pushStandstill.ts";

/** The push alert counts spans of this name: one is enough, because it concerns every phone. */
export const APNS_REFUSED_SPAN = "relay.apns_deliveries.refused";

const FIRST_PAUSE_SECONDS = 30;
// A job is valid for ten minutes. A later try has to begin before that, with room for the queue.
const LAST_TRY_SECONDS = 9.5 * 60;

// The phone's side, not ours: an old or false token, and a connection Apple closed as idle.
const NOT_OUR_FAULT = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
  "IdleTimeout",
]);

/** `retryInSeconds`: Apple did not take the message, and the queue should bring the job again. */
export type ApnsJobResult = RelayDeliveryResult & { readonly retryInSeconds?: number };

export class ApnsRequestRefused extends Schema.TaggedError<ApnsRequestRefused>()(
  "ApnsRequestRefused",
  { status: Schema.Number, reason: Schema.String },
) {
  override get message(): string {
    return `Apple refused the relay's own key, topic or request: ${this.status} ${this.reason}.`;
  }
}

/** Only sending can end so. Publishing a thread queues, and its callers need not know this one. */
export type ApnsJobError = ApnsDeliveryError | ApnsRequestRefused;

/** What a request without a usable answer means for a second one. */
export function apnsFailure(error: ApnsError): NonNullable<ApnsDeliveryResult["failure"]> {
  if (error._tag !== "ApnsHttpRequestError") return "unsigned";
  if (error.status !== null) {
    return error.status === 429 || error.status >= 500 ? "not-taken" : "maybe-taken";
  }
  // After a timeout the request is out, and Apple may well deliver it.
  return !Cause.isTimeoutError(error.cause) &&
    error.cause instanceof Error &&
    error.cause.message === "TransportError"
    ? "disconnected"
    : "maybe-taken";
}

const ageSeconds = (queuedAt: string, now: DateTime.DateTime): number =>
  Math.max(0, Math.floor((now.epochMilliseconds - Date.parse(queuedAt)) / 1_000));

function retryAfterSeconds(value: string | null | undefined, now: DateTime.DateTime): number {
  if (!value) return 0;
  if (/^\d{1,6}$/.test(value.trim())) return Number(value);
  return Option.match(DateTime.make(value), {
    onNone: () => 0,
    onSome: (until) =>
      Math.max(0, Math.ceil((until.epochMilliseconds - now.epochMilliseconds) / 1_000)),
  });
}

/**
 * The pause before the next try, or undefined when there is none. Each lasts as long as the job is
 * old, so they grow by themselves and end inside its ten minutes, before the queue gives up.
 */
export function laterTry(
  result: ApnsDeliveryResult,
  job: { readonly queuedAt: string; readonly notification?: ApnsNotificationPayload },
  now: DateTime.DateTime,
): { readonly retryInSeconds: number } | undefined {
  const notTaken =
    result.status === 429 ||
    result.status >= 500 ||
    result.reason === "IdleTimeout" ||
    result.failure === "not-taken" ||
    // Apple merges a repeated notification into one entry, but it cannot merge a card's alert.
    (result.failure === "disconnected" && job.notification !== undefined);
  if (result.ok || !notTaken) return undefined;
  const age = ageSeconds(job.queuedAt, now);
  const pause = Math.max(FIRST_PAUSE_SECONDS, age, retryAfterSeconds(result.retryAfter, now));
  return age + pause < LAST_TRY_SECONDS ? { retryInSeconds: pause } : undefined;
}

/** Fails for a refusal that is the relay's own fault, so that the push alert sees it. */
export const failWhenRefused = Effect.fnUntraced(function* (
  result: ApnsDeliveryResult,
  apns: ApnsCredentials,
  target: { readonly aps_environment?: "sandbox" | "production" | null },
) {
  // A development phone gets a 403 from a production key by design.
  const ownEnvironment = !target.aps_environment || target.aps_environment === apns.environment;
  const answered = result.status >= 400 && result.status < 500;
  const ordinary =
    [410, 413, 429].includes(result.status) || NOT_OUR_FAULT.has(result.reason ?? "");
  if (result.failure !== "unsigned" && (!answered || ordinary || !ownEnvironment)) return;
  return yield* Effect.fail(
    new ApnsRequestRefused({
      status: result.status,
      // Apple's reasons are single words. Any other text stays out of the logs.
      reason:
        result.failure ??
        (/^[A-Za-z]{1,64}$/.test(result.reason ?? "") ? result.reason! : "unknown"),
    }),
  ).pipe(Effect.withSpan(APNS_REFUSED_SPAN));
});

const decodeShownCard = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ queuedAt: Schema.String })),
);

/**
 * Whether the phone already shows a card that was queued after this one. Sending this one would put
 * the older picture over the newer. Both times are the relay's own, from the moment a card is queued:
 * the time of delivery would not do, because a newer card can be queued before an older one arrives.
 */
export const cardWasReplaced = (
  job: { readonly queuedAt: string },
  target: { readonly last_aggregate_json: string | null },
): boolean =>
  Option.exists(
    decodeShownCard(target.last_aggregate_json),
    (shown) => job.queuedAt < shown.queuedAt,
  );

/** A job past its ten minutes is over. As a failure it would bring its whole batch back. */
export const finishExpiredJob = (error: ApnsDeliveryJobExpired): Effect.Effect<null> =>
  Effect.annotateCurrentSpan({ [JOB_EXPIRED]: true }).pipe(
    Effect.andThen(Effect.logWarning(error.message)),
    Effect.as(null),
  );

export interface ApnsQueueMessage {
  readonly body: unknown;
  readonly retry?: (options?: { readonly delaySeconds?: number }) => void;
}

/** Cloudflare keeps the first decision about a message, so a later failure of the batch is harmless. */
export const settleMessage =
  (message: ApnsQueueMessage) =>
  (job: Effect.Effect<ApnsJobResult, ApnsJobError>): Effect.Effect<void, ApnsDeliveryError> =>
    job.pipe(
      Effect.flatMap(({ retryInSeconds }) =>
        Effect.sync(() => {
          if (retryInSeconds !== undefined) message.retry?.({ delaySeconds: retryInSeconds });
        }),
      ),
      // The span has failed by now. The queue must not bring the job again: the key stays wrong.
      Effect.catchTags({ ApnsRequestRefused: (error) => Effect.logError(error.message) }),
    );
