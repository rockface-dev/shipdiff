import {
  RESTART_GIVEN_UP_NOTICE,
  RESTART_GOES_ON_NOTICE,
} from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-i18n";
import type { M } from "gt-i18n";

const RESTART_NOTICE_LABELS: Readonly<Record<string, string>> = {
  [RESTART_GOES_ON_NOTICE]: msg(
    "The server restarted while this thread was working. The thread goes on by itself. When there are many, they go on one after another, as soon as enough memory is free. Send a message to start it now.",
  ),
  [RESTART_GIVEN_UP_NOTICE]: msg(
    "The server restarted several times in a row while this thread was working, so the thread no longer goes on by itself. Send a message to go on.",
  ),
};

/** Their point stands at the end, so they are never cut off to one line. */
export const isRestartNotice = (message: string) => Object.hasOwn(RESTART_NOTICE_LABELS, message);

/** Any other notice is the server's or an agent's own words and shows as written. */
export function restartNoticeLabel(message: string, resolve: M): string {
  const label = RESTART_NOTICE_LABELS[message];
  return label === undefined ? message : resolve(label);
}
