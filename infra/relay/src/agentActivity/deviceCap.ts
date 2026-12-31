import * as Effect from "effect/Effect";
import * as Order from "effect/Order";

import type { ApnsCredentials } from "../Config.ts";
import type { Devices } from "./Devices.ts";

/**
 * Every phone of an account gets a request to Apple for each notification. Nobody owns this many:
 * the nearest is a tester who installs the app anew every day.
 */
export const MAX_DEVICES_PER_ACCOUNT = 50;

/** Phones that ring stay longest, then those that registered last. */
const byUse = Order.combine(
  Order.mapInput(Order.Boolean, (device: Listed) => device.notifications.enabled),
  Order.mapInput(Order.String, (device: Listed) => device.updatedAt),
);
interface Listed {
  readonly deviceId: string;
  readonly updatedAt: string;
  readonly notifications: { readonly enabled: boolean };
}

/** The phone in the person's hand always stays. A failure here must not fail its registration. */
export const forgetSurplusDevices = Effect.fn("relay.devices.forget_surplus")(
  function* (
    apns: ApnsCredentials | null,
    devices: Devices["Service"],
    current: { readonly userId: string; readonly deviceId: string },
  ) {
    if (apns === null) return;
    const listed = yield* devices.listForUser({ userId: current.userId });
    const surplus = listed
      .filter((device) => device.deviceId !== current.deviceId)
      .toSorted(Order.flip(byUse))
      .slice(MAX_DEVICES_PER_ACCOUNT - 1);
    if (surplus.length === 0) return;
    yield* Effect.annotateCurrentSpan({ "relay.mobile.surplus_devices": surplus.length });
    yield* Effect.forEach(
      surplus,
      (device) => devices.unregister({ userId: current.userId, deviceId: device.deviceId }),
      { discard: true },
    );
  },
  Effect.catch((error) =>
    Effect.logWarning("surplus phones were not removed", { errorTag: error._tag }),
  ),
);
