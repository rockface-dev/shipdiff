import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as RelaySchema from "../src/persistence/schema.ts";
import { apnsToken } from "../testkit/story/apnsTokens.ts";
import * as Story from "../testkit/story/Story.ts";

// The story relay's own app is com.t3tools.t3code.
const ANOTHER_APP = "com.example.another-app";
const SILENT_CARD = { liveActivitiesEnabled: false };

const listed = (body: unknown) =>
  (
    body as {
      readonly devices: ReadonlyArray<{
        readonly deviceId: string;
        readonly notifications: { readonly enabled: boolean };
      }>;
    }
  ).devices
    .map((device) => `${device.deviceId}:${device.notifications.enabled ? "on" : "off"}`)
    .toSorted();

describe("Spec: which phones the relay sends to", () => {
  it.effect("another app's phone and a false token register, and Apple never hears of them", () => {
    const alice = Story.User.ref("user_targets");
    const box = Story.Host.ref("env-targets");
    const own = Story.Device.ios("own", {
      bundleId: "com.t3tools.t3code",
      preferences: SILENT_CARD,
    });
    const nameless = Story.Device.ios("older-build", { preferences: SILENT_CARD });
    const variant = Story.Device.ios("variant", {
      bundleId: "com.t3tools.t3code.dev",
      preferences: SILENT_CARD,
    });
    const foreign = Story.Device.ios("foreign", { bundleId: ANOTHER_APP });
    const bent = {
      ...Story.Device.ios("bent", { preferences: SILENT_CARD }),
      pushToken: `../../4/broadcasts?x=${"a".repeat(64)}`,
    };

    return Story.make({ name: "push-targets", recordSpans: true })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      ...[own, nameless, variant, foreign, bent].flatMap((phone) => [
        Story.User.registerDevice(alice, phone),
        Story.ok(),
      ]),
      Story.User.registerLiveActivity(alice, foreign, "foreign-card"),
      Story.ok(),
      Story.User.listDevices(alice),
      Story.response("the list says where notifications are off", (res) => {
        expect(listed(res.body)).toEqual([
          "bent:off",
          "foreign:off",
          "older-build:on",
          "own:on",
          "variant:off",
        ]);
      }),
      Story.expect("the request's span says why", ({ ctx }) => {
        const reasons = ctx.spans.flatMap(
          (span) => span.attributes.get("relay.mobile.push_token_ignored") ?? [],
        );
        expect(reasons.toSorted()).toEqual(["another app", "another app", "not an APNs token"]);
      }),
      Story.drainApns(),
      Story.External.clearRecorded("apns"),
      Story.Host.publishActivity(box, "thread-1", { phase: "waiting_for_input" }),
      Story.ok(),
      Story.drainApns(),
      Story.expect("only our own app's phones are sent to, under our own topic", ({ ctx }) => {
        expect(
          ctx.http.apnsRequests
            .map((request) => `${request.url.split("/").at(-1)} ${request.headers["apns-topic"]}`)
            .toSorted(),
        ).toEqual(["apns-older-build com.t3tools.t3code", "apns-own com.t3tools.t3code"]);
      }),
    );
  });

  it.effect("rows stored before the relay checked them are not sent to either", () => {
    const alice = Story.User.ref("user_stored");
    const box = Story.Host.ref("env-stored");
    const row = (deviceId: string, bundleId: string | null, pushToken: string) => ({
      userId: alice.userId,
      deviceId,
      platform: "ios" as const,
      iosMajorVersion: 18,
      bundleId,
      pushToken,
      preferencesJson: Story.ALL_ENABLED_PREFERENCES,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    return Story.make({ name: "push-targets-stored" })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      Story.do("store phones as the relay did while push was off", ({ ctx }) =>
        Effect.promise(() =>
          ctx.db
            .insert(RelaySchema.relayMobileDevices)
            .values([
              row("good", null, apnsToken("good")),
              row("foreign", ANOTHER_APP, apnsToken("foreign")),
              row("short", null, "abcdef"),
              row("text", null, "x".repeat(64)),
            ]),
        ),
      ),
      Story.Host.publishActivity(box, "thread-1", { phase: "waiting_for_approval" }),
      Story.ok(),
      Story.drainApns(),
      Story.expect("one request, for the good one", ({ ctx }) => {
        expect(ctx.http.apnsRequests.map((request) => request.url.split("/").at(-1))).toEqual([
          "good",
        ]);
      }),
      Story.External.clearRecorded("apns"),
      Story.Host.publishActivity(box, "thread-2", { phase: "waiting_for_approval" }),
      Story.ok(),
      // Its old token stays stored, so only the app's name tells that it is another one now.
      Story.User.registerDevice(alice, Story.Device.ios("good", { bundleId: ANOTHER_APP })),
      Story.ok(),
      Story.drainApns(),
      Story.expect("the job that waited is not sent either", ({ ctx }) => {
        expect(ctx.http.apnsRequests).toEqual([]);
      }),
    );
  });

  it.effect("a relay without push keeps what a phone says, as before", () => {
    const alice = Story.User.ref("user_no_push");
    const phone = { ...Story.Device.ios("any", { bundleId: ANOTHER_APP }), pushToken: "any text" };
    return Story.make({ name: "push-targets-off", config: { apns: null } })(
      Story.User.registerDevice(alice, phone),
      Story.ok(),
      Story.expect("the row is unchanged", ({ ctx }) =>
        Effect.promise(() => ctx.db.select().from(RelaySchema.relayMobileDevices)).pipe(
          Effect.map((rows) => {
            expect(rows.map((stored) => [stored.bundleId, stored.pushToken])).toEqual([
              [ANOTHER_APP, "any text"],
            ]);
          }),
        ),
      ),
    );
  });
});
