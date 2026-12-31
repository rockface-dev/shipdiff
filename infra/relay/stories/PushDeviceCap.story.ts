import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { MAX_DEVICES_PER_ACCOUNT } from "../src/agentActivity/deviceCap.ts";
import * as RelaySchema from "../src/persistence/schema.ts";
import * as Story from "../testkit/story/Story.ts";

const alice = Story.User.ref("user_cap");
const row = (userId: string, deviceId: string, minute: number, pushToken: string | null) => ({
  userId,
  deviceId,
  platform: "ios" as const,
  iosMajorVersion: 18,
  pushToken,
  preferencesJson: Story.ALL_ENABLED_PREFERENCES,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`,
});
// The account is full. The phone that rings is the oldest entry, the silent one the second oldest.
const stored = [
  row(alice.userId, "oldest-rings", 1, "token-oldest"),
  row(alice.userId, "old-silent", 2, null),
  ...Array.from({ length: MAX_DEVICES_PER_ACCOUNT - 2 }, (_, index) =>
    row(alice.userId, `phone-${index}`, 3 + index, `token-${index}`),
  ),
  row("someone-else", "their-old-silent", 1, null),
];

const afterOneMore = (name: string, push: boolean, check: (ids: ReadonlyArray<string>) => void) =>
  Story.make({ name, ...(push ? {} : { config: { apns: null } }) })(
    Story.do("fill the account", ({ ctx }) =>
      Effect.promise(() => ctx.db.insert(RelaySchema.relayMobileDevices).values(stored)),
    ),
    Story.User.registerDevice(alice, Story.Device.ios("new-phone")),
    Story.ok(),
    Story.expect("who is left", ({ ctx }) =>
      Effect.promise(() => ctx.db.select().from(RelaySchema.relayMobileDevices)).pipe(
        Effect.map((rows) => check(rows.map((device) => device.deviceId))),
      ),
    ),
  );

describe("Spec: how many phones one account can have", () => {
  it.effect("over the limit the new phone stays, and the oldest silent one goes", () =>
    afterOneMore("device-cap", true, (ids) => {
      expect(ids).toHaveLength(MAX_DEVICES_PER_ACCOUNT + 1);
      expect(ids).toEqual(
        expect.arrayContaining(["new-phone", "oldest-rings", "their-old-silent"]),
      );
      expect(ids).not.toContain("old-silent");
    }),
  );

  it.effect("a relay without push forgets no phone", () =>
    afterOneMore("device-cap-off", false, (ids) => {
      expect(ids).toHaveLength(MAX_DEVICES_PER_ACCOUNT + 2);
    }),
  );
});
