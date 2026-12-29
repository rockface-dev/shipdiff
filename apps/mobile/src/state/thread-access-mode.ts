import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { createAccessModePicks } from "@t3tools/client-runtime/state/threads";

import { appAtomRegistry } from "./atom-registry";
import { sayWhenSilent } from "./say-when-silent";
import { environmentShell } from "./shell";
import { heldAccessModesAtom, threadAccessDraft } from "./thread-access-draft";
import { environmentThreadShells, threadEnvironment } from "./threads";

const LABEL = "save permission settings";

const picks = createAccessModePicks({
  ...threadAccessDraft,
  registry: appAtomRegistry,
  threadShellAtom: (ref) => environmentThreadShells.threadShellAtom(ref),
  shellStateAtom: environmentShell.stateAtom,
  save: ({ environmentId, threadId }, runtimeMode) =>
    runAtomCommand(
      appAtomRegistry,
      threadEnvironment.setRuntimeMode,
      { environmentId, input: { threadId, runtimeMode } },
      { label: LABEL },
    ),
  say: (failure) => sayWhenSilent(LABEL, failure, undefined),
});

/** Saves the mode on the started thread, or says why it does not hold yet. */
export const pickThreadAccessMode = picks.pick;

export const followThreadAccessModes = () => picks.follow(heldAccessModesAtom);
