import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isEnvironmentRpcUnavailable,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type M, msg } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";

/**
 * Tells the person that a press did not reach the computer, or that nobody knows whether it did.
 * What the server itself refused is left alone: it knows the press, and the screen follows it.
 */
export function sayWhenNotReached<A, E>(
  result: AtomCommandResult<A, E>,
  m: M,
): AtomCommandResult<A, E> {
  if (result._tag !== "Failure") return result;
  const error = squashAtomCommandFailure(result);
  if (!isEnvironmentRpcUnavailable(error)) return result;
  const sentence = errorDisplayMessage(error, m) ?? error.message;
  if (error.outcomeUnknown === true) Dialog.alert(sentence);
  else Dialog.alert(m(msg("Not sent")), sentence);
  return result;
}
