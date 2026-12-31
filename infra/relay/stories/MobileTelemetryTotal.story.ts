import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as DailyTotal from "../src/mobileTelemetry/DailyTotal.ts";
import * as Story from "../testkit/story/Story.ts";

const PROJECT_ID = "d763fcb8-d37c-41ea-a773-b54a0ab4a454";
const REPORT = { resourceMetrics: [] };
const send = Story.Telemetry.send(PROJECT_ID, "metrics", REPORT);
const COST = JSON.stringify(REPORT).length + DailyTotal.REQUEST_OVERHEAD_BYTES;

describe("Spec: the total of app reports in a day", () => {
  it.effect("is counted for all apps together and refuses the rest", () =>
    Story.make({ name: "telemetry-total", recordSpans: true })(
      Story.do("leave room for one report", ({ ctx }) =>
        Effect.sync(() => {
          const filler = DailyTotal.DAILY_TOTAL_BYTES - COST;
          expect(DailyTotal.spend(ctx.dailyTotal.storage, filler, Story.DEFAULT_START_TIME)).toBe(
            "taken",
          );
        }),
      ),
      send,
      Story.ok(),
      Story.expect("the report went out", ({ ctx }) => {
        expect(ctx.http.axiomRequests).toHaveLength(1);
      }),
      send,
      Story.status(429),
      Story.Telemetry.send(PROJECT_ID, "logs", REPORT, { ip: "203.0.113.8" }),
      Story.status(429),
      Story.expect("nothing more went out, and each refused call says why", ({ ctx }) => {
        expect(ctx.http.axiomRequests).toHaveLength(1);
        const refused = ctx.spans.filter(
          (span) => span.attributes.get("relay.mobile_telemetry.outcome") === "daily_total_reached",
        );
        expect(refused).toHaveLength(2);
      }),
      Story.advance("1 day"),
      send,
      Story.ok(),
    ),
  );

  it.effect("sends nothing on while the total cannot be asked", () =>
    Story.make({ name: "telemetry-total-unavailable" })(
      Story.do("the total does not answer", ({ ctx }) =>
        Effect.sync(() => {
          ctx.dailyTotal.spend = () => Effect.die("overloaded");
        }),
      ),
      send,
      Story.status(503),
      Story.expect("nothing went out", ({ ctx }) => {
        expect(ctx.http.axiomRequests).toEqual([]);
      }),
    ),
  );
});
