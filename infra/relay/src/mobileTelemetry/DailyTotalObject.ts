import type * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import * as DailyTotal from "./DailyTotal.ts";

/** One object counts for every Cloudflare location; a rate limiter counts in each one apart. */
export class MobileTelemetryDailyTotalObject extends Cloudflare.DurableObject<
  MobileTelemetryDailyTotalObject,
  {
    readonly spend: (
      bytes: number,
    ) => Effect.Effect<DailyTotal.Spent, never, Alchemy.RuntimeContext>;
  }
>()("MobileTelemetryDailyTotalObject") {}

export const layer = MobileTelemetryDailyTotalObject.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    // Only the per-object inner Effect may access storage.
    return Effect.succeed({
      spend: Effect.fnUntraced(function* (bytes: number) {
        return DailyTotal.spend(state.storage.kv, bytes, yield* Clock.currentTimeMillis);
      }),
    });
  }),
);
