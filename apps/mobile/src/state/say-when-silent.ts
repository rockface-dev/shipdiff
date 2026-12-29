import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isLostTransportCause } from "@t3tools/client-runtime/rpc";
import {
  type AtomCommandResult,
  isEnvironmentRpcUnavailable,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import { getMessages, msg } from "gt-react-native";

// The labels of commands that a person starts and whose screen says nothing when they fail.
// A label that is missing here stays as silent as before; one whose screen speaks must not be here.
const SETTINGS =
  /^(save (source control providers|permission settings)|agentFeedback update|.+ beta update)$/;
const ACTIONS =
  /^(work locally|merge thread back|retry setup|terminal clear|project name update|route (reorder|removal)|environment (remove|toggle|pin)|(sign out of|bind project to) .+|environment-data:device:list)$/;

const REPEAT_MS = 2_000;
const justSaid = new Set<string>();

/** Loaded when needed: Android's dialog reads preferences, which are saved by a command. */
const showAlert = async (title: string, message?: string) =>
  (await import("../components/ui/Dialog")).alert(title, message);

/** Says that a press failed, for the commands above. Several that fail together say it once. */
export async function sayWhenSilent(
  label: string,
  result: AtomCommandResult<unknown, unknown>,
  signal: AbortSignal | undefined,
  alert: (title: string, message?: string) => unknown = showAlert,
): Promise<void> {
  if (result._tag !== "Failure" || signal?.aborted) return;
  const isSetting = SETTINGS.test(label);
  if (!isSetting && !ACTIONS.test(label)) return;
  const m = await getMessages();
  const failed = isSetting ? m(msg("Could not save settings")) : m(msg("Something went wrong"));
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
  await alert(title, description);
}
