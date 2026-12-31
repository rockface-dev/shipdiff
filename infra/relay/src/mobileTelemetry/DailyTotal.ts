import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

/**
 * What the relay hands on in one UTC day, for all apps together. An app's day is about 50 KB, so
 * this is room for some 20,000 of them.
 */
export const DAILY_TOTAL_BYTES = 1_000_000_000;
/** The receiver counts the whole request, so each one also counts for its address and headers. */
export const REQUEST_OVERHEAD_BYTES = 1024;

export type Spent = "taken" | "refused";

interface Total {
  readonly day: string;
  readonly used: number;
}

/** A Durable Object's synchronous storage: no other call comes between the read and the write. */
export interface TotalStorage {
  readonly get: (key: string) => unknown;
  readonly put: (key: string, value: Total) => void;
}

const KEY = "total";

/** Takes `bytes` from the day's total: all of them, or none when they do not fit. */
export const spend = (storage: TotalStorage, bytes: number, now: number): Spent => {
  const kept = (storage.get(KEY) as Total | undefined) ?? { day: "", used: 0 };
  const today = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(now));
  // A clock that runs behind must not open a fresh day.
  const total = today > kept.day ? { day: today, used: 0 } : kept;
  if (total.used + bytes > DAILY_TOTAL_BYTES) return "refused";
  storage.put(KEY, { day: total.day, used: total.used + bytes });
  return "taken";
};

export class MobileTelemetryDailyTotal extends Context.Service<
  MobileTelemetryDailyTotal,
  { readonly spend: (bytes: number) => Effect.Effect<Spent> }
>()("t3code-relay/mobileTelemetry/DailyTotal/MobileTelemetryDailyTotal") {}

/**
 * Why a body of this size may not go out now, or undefined when it may. Never fails open: without
 * an answer nothing goes out. The app keeps what gets 429 or 503 and sends it later.
 */
export const refusal = Effect.fnUntraced(function* (
  dailyTotal: MobileTelemetryDailyTotal["Service"],
  bodyBytes: number,
) {
  const spent = yield* dailyTotal.spend(bodyBytes + REQUEST_OVERHEAD_BYTES).pipe(
    Effect.timeout("1 second"),
    Effect.catchCause((cause) =>
      Effect.logWarning("Mobile telemetry daily total unavailable", { cause }).pipe(
        Effect.as("unavailable" as const),
      ),
    ),
  );
  if (spent === "taken") return undefined;
  if (spent === "unavailable") {
    return { status: 503, error: "daily_total_unavailable", retryAfter: "60" };
  }
  return { status: 429, error: "daily_total_reached", retryAfter: "3600" };
});
