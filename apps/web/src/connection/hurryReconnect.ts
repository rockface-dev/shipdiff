import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentCatalog } from "./catalog";

/**
 * A shorter wait ends by itself soon enough. Each hurried try starts the waits low again, so this
 * also keeps quick taps from asking a computer that is off once per press.
 */
const WORTH_HURRYING_MS = 2_000;

/** Tries a lost connection now instead of at the end of its wait. A running attempt goes on. */
export function hurryReconnect(environmentId: EnvironmentId): void {
  const state = Option.getOrNull(
    AsyncResult.value(appAtomRegistry.get(environmentCatalog.stateAtom(environmentId))),
  );
  if (state?.phase !== "backoff" || (state.retryAt ?? 0) - Date.now() <= WORTH_HURRYING_MS) return;
  void runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId, {
    reportFailure: false,
  });
}
