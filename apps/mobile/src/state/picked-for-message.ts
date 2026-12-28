import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";

interface Picks {
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
}

/**
 * The settings a queued message carries: only what the person picked on this phone, or a stand-in
 * for a thread whose own model cannot run. The phone's copy of the thread may be hours old by the
 * time the message leaves, and would undo what another device chose since.
 */
export function pickedForMessage(
  picks: Picks,
  thread: { readonly modelSelection: ModelSelection },
  modelSelection: ModelSelection,
): Picks {
  return {
    ...(picks.modelSelection !== undefined || modelSelection !== thread.modelSelection
      ? { modelSelection }
      : {}),
    ...(picks.runtimeMode !== undefined ? { runtimeMode: picks.runtimeMode } : {}),
  };
}

/** Names a model to the server only for a pick; without one the server keeps the thread's own. */
export function namedModel(message: Picks, modelSelection: ModelSelection): Picks {
  return message.modelSelection === undefined ? {} : { modelSelection };
}
