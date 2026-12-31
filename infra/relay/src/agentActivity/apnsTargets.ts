import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";

import type { ApnsCredentials } from "../Config.ts";
import type { TargetRow } from "./LiveActivities.ts";

// Apple: the token is "hexadecimal bytes" of variable length, "do not hard-code their size". It ends
// up in the URL of the request, so nothing else may pass.
const APNS_TOKEN = /^(?:[0-9a-f]{2}){16,256}$/i;

const apnsToken = (token: string | null | undefined): string | null =>
  token && APNS_TOKEN.test(token) ? token : null;

// Builds from before the app sent its bundle ID name none.
const isOurApp = (apns: ApnsCredentials, bundleId: string | null | undefined): boolean =>
  !bundleId || bundleId === apns.bundleId;

/**
 * The phone as the relay may send to it, or null for a phone of another app. The relay's Apple key
 * can cover other apps too, so what a phone says about itself must not choose the app.
 */
export function servedTarget(apns: ApnsCredentials | null, target: TargetRow): TargetRow | null {
  if (apns === null || !isOurApp(apns, target.bundle_id)) return null;
  return {
    ...target,
    push_token: apnsToken(target.push_token),
    activity_push_token: apnsToken(target.activity_push_token),
  };
}

/**
 * Keeps the registration and leaves out tokens the relay will not use. An error would make the app
 * call the whole registration failed. A phone that had a token before keeps the stored one, and the
 * device list may still say "on", but `servedTarget` sends it nothing while it names another app.
 */
export const servedRegistration = Effect.fnUntraced(function* (
  apns: ApnsCredentials | null,
  registration: RelayDeviceRegistrationRequest,
) {
  if (apns === null || registration.platform !== "ios") return registration;
  const { pushToken, pushToStartToken, ...rest } = registration;
  const ours = isOurApp(apns, registration.bundleId);
  const push = ours ? apnsToken(pushToken) : null;
  const pushToStart = ours ? apnsToken(pushToStartToken) : null;
  if ((pushToken && !push) || (pushToStartToken && !pushToStart)) {
    yield* Effect.annotateCurrentSpan({
      "relay.mobile.push_token_ignored": ours ? "not an APNs token" : "another app",
    });
  }
  return {
    ...rest,
    ...(push ? { pushToken: push } : {}),
    ...(pushToStart ? { pushToStartToken: pushToStart } : {}),
  };
});
