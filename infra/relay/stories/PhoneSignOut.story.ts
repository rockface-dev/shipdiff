import { describe, expect, it } from "@effect/vitest";
import { eq } from "drizzle-orm";
import * as Effect from "effect/Effect";

import * as RelaySchema from "../src/persistence/schema.ts";
import * as Story from "../testkit/story/Story.ts";

const START = "2026-12-27T12:00:00.000Z";
const links = RelaySchema.relayEnvironmentLinks;

const connectedFrom = (host: Story.HostRef, deviceId: string) =>
  Story.do(`${host.id} was connected from ${deviceId}`, ({ ctx }) =>
    Effect.promise(() =>
      ctx.db
        .update(links)
        .set({ createdByDeviceId: deviceId })
        .where(eq(links.environmentId, host.id)),
    ),
  );

describe("Spec: signing out on a phone", () => {
  const story = Story.make({ name: "phone-sign-out", startTime: START });

  it.effect("takes this phone of this account out of the database, and nothing else", () => {
    const leaver = Story.User.ref("user_leaver");
    const other = Story.User.ref("user_other");
    // One phone that both accounts used, and a second phone of the account that signs out.
    const phone = Story.Device.ios("shared-phone", { pushToken: "apns-1" });
    const second = Story.Device.ios("second-phone", { pushToken: "apns-2" });
    const [fromPhone, fromSecond, ofOther] = ["env-a", "env-b", "env-c"].map((id) =>
      Story.Host.ref(id),
    ) as [Story.HostRef, Story.HostRef, Story.HostRef];
    const dpop = Story.Dpop.ref("phone");

    return story(
      Story.User.link(leaver, fromPhone),
      connectedFrom(fromPhone, "shared-phone"),
      Story.User.link(leaver, fromSecond),
      connectedFrom(fromSecond, "second-phone"),
      Story.User.link(other, ofOther),
      connectedFrom(ofOther, "shared-phone"),
      Story.User.registerDevice(leaver, phone, { dpop }),
      Story.User.registerLiveActivity(leaver, phone, "activity-1", { dpop }),
      Story.User.registerDevice(leaver, second),
      Story.User.registerLiveActivity(leaver, second, "activity-2"),
      Story.User.registerDevice(other, phone, { dpop }),
      Story.User.registerLiveActivity(other, phone, "activity-3", { dpop }),
      Story.ok(),

      Story.do("the first account signs out on the shared phone", (state) =>
        state
          .dpopHttp(leaver, dpop, "DELETE", "/v1/mobile/devices/shared-phone")
          .pipe(Effect.asVoid),
      ),
      Story.ok({ ok: true }),
      Story.expect("only its own rows are gone, and its computers stay connected", ({ ctx }) =>
        Effect.promise(async () => {
          const key = (row: { readonly userId: string; readonly deviceId: string }) =>
            `${row.userId} ${row.deviceId}`;
          const left = ["user_leaver second-phone", "user_other shared-phone"];
          const devices = await ctx.db.select().from(RelaySchema.relayMobileDevices);
          expect(devices.map(key).toSorted()).toEqual(left);
          const activities = await ctx.db.select().from(RelaySchema.relayLiveActivities);
          expect(activities.map(key).toSorted()).toEqual(left);
          const rows = await ctx.db.select().from(links).orderBy(links.environmentId);
          expect(
            rows.map((row) => [row.environmentId, row.createdByDeviceId, row.revokedAt]),
          ).toEqual([
            ["env-a", null, null],
            ["env-b", "second-phone", null],
            ["env-c", "shared-phone", null],
          ]);
        }),
      ),
    );
  });
});
