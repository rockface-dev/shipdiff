import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isLostTransportCause } from "@t3tools/client-runtime/rpc";
import {
  type AtomCommandResult,
  isEnvironmentRpcUnavailable,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";

// The labels of commands that a person starts and whose screen says nothing when they fail.
// A label that is missing here stays as silent as before; one whose screen speaks must not be here.
const SETTINGS =
  /^(environment-data:server:update-settings|save (repository account|source control providers|.+ (settings|token)))$/;
const ACTIONS =
  /^(open in editor|Remove route|Reorder routes|Refresh provider status|(sign out of|bind project to) .+|environment-data:(device:configure|commands:thread:(unlink-pull-request|watch-pull-request|retry-workspace-preparation)))$/;

const REPEAT_MS = 2_000;
const justSaid = new Set<string>();

/** Says that a press failed, for the commands above. Several that fail together say it once. */
export async function sayWhenSilent(
  label: string,
  result: AtomCommandResult<unknown, unknown>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (result._tag !== "Failure" || signal?.aborted) return;
  const isSetting = SETTINGS.test(label);
  if (!isSetting && !ACTIONS.test(label)) return;
  const m = await getMessages();
  const failed = isSetting ? m(msg("Setting not saved")) : m(msg("Action failed"));
  const error = squashAtomCommandFailure(result);
  let title = failed;
  let description: string | undefined;
  if (isLostTransportCause(result.cause)) {
    // Without an answer, it may have worked.
    title = m(msg("The connection dropped before this finished."));
  } else if (isEnvironmentRpcUnavailable(error)) {
    description = m(msg("Reconnect to this environment and try again."));
  } else {
    // A defect's text is for developers.
    const reason = Cause.hasDies(result.cause) ? null : errorDisplayMessage(error, m);
    description = reason ?? m(msg("An error occurred."));
  }
  const said = description ?? title;
  if (justSaid.has(said)) return;
  justSaid.add(said);
  setTimeout(() => justSaid.delete(said), REPEAT_MS);
  toastManager.add({ type: "error", title, description });
}
