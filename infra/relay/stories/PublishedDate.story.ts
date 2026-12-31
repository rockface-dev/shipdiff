import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as RelaySchema from "../src/persistence/schema.ts";
import * as Story from "../testkit/story/Story.ts";

const START = "2026-07-01T12:00:00.000Z";
const DAY_SECONDS = 24 * 60 * 60;

const expectDates = (label: string, expected: ReadonlyArray<string>) =>
  Story.expect(label, ({ ctx }) =>
    Effect.promise(() => ctx.db.select().from(RelaySchema.relayAgentActivityRows)).pipe(
      Effect.map((rows) => {
        expect(rows.map((row) => row.updatedAt)).toEqual(expected);
      }),
    ),
  );

describe("Spec: the date a computer gives its thread", () => {
  const alice = Story.User.ref("user_dates");
  const box = Story.Host.ref("env-dates");
  const phone = Story.Device.ios("phone");

  for (const [what, updatedAt] of [
    ["a date years ahead", "2031-07-01T12:00:00.000Z"],
    ["a text that is no date", "soon"],
  ] as const) {
    it.effect(`${what} keeps neither the card nor the row beyond a day`, () =>
      Story.make({ name: "published-date" })(
        Story.User.link(alice, box, { managedTunnelsEnabled: false }),
        Story.User.registerDevice(alice, phone),
        Story.ok(),
        Story.User.registerLiveActivity(alice, phone, "card"),
        Story.ok(),
        Story.drainApns(),
        Story.External.clearRecorded("apns"),
        Story.Host.publishActivity(box, "thread-1", { phase: "waiting_for_input", updatedAt }),
        Story.ok(),
        Story.drainApns(),
        Story.expect("the card is out of date after a day", ({ ctx }) => {
          const cards = ctx.http.apnsRequests.map(
            (request) =>
              (JSON.parse(request.bodyText) as { aps: { "stale-date"?: number } }).aps[
                "stale-date"
              ],
          );
          expect(cards).toEqual([Date.parse(START) / 1_000 + DAY_SECONDS]);
        }),
        expectDates("the row has the relay's time", [START]),
        Story.advance("25 hours"),
        Story.cron(),
        expectDates("the clean-up takes the row", []),
      ),
    );
  }

  it.effect("a clock a little ahead and any past date stay as they are", () =>
    Story.make({ name: "published-date-kept" })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      ...["2026-07-01T12:04:00.000Z", "2026-07-01T11:00:00.000Z"].flatMap((updatedAt) => [
        Story.Host.publishActivity(box, "thread-1", { updatedAt }),
        Story.ok(),
        expectDates(updatedAt, [updatedAt]),
      ]),
    ),
  );
});
