import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isEnvironmentRpcUnavailable,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { M } from "gt-react";

import { stackedThreadToast, toastManager } from "./ui/toast";

/**
 * Says that a command got no answer, and returns whether it did. Without an answer it may have
 * worked, so the title does not say that it failed.
 */
export function toastLostReply(
  result: AtomCommandResult<unknown, unknown>,
  resolve: M,
  data?: Parameters<typeof stackedThreadToast>[0]["data"],
): boolean {
  if (result._tag !== "Failure") return false;
  const error = squashAtomCommandFailure(result);
  if (!isEnvironmentRpcUnavailable(error) || error.outcomeUnknown !== true) return false;
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: errorDisplayMessage(error, resolve),
      timeout: 0,
      ...(data === undefined ? {} : { data }),
    }),
  );
  return true;
}
