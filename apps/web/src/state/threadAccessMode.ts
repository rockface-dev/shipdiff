import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { createAccessModePicks } from "@t3tools/client-runtime/state/threads";
import * as Atom from "effect/reactivity/Atom";

import { useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { sayWhenSilent } from "./sayWhenSilent";
import { environmentShell } from "./shell";
import { environmentThreadShells, threadEnvironment } from "./threads";

const LABEL = "save permission settings";

const picks = createAccessModePicks({
  registry: appAtomRegistry,
  threadShellAtom: (ref) => environmentThreadShells.threadShellAtom(ref),
  shellStateAtom: environmentShell.stateAtom,
  held: (ref) => useComposerDraftStore.getState().getComposerDraft(ref)?.runtimeMode ?? null,
  hold: (ref, mode) => useComposerDraftStore.getState().setRuntimeMode(ref, mode),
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

export function followThreadAccessModes(): () => void {
  // A thread not started yet has its mode in the draft alone, whatever it is.
  const heldModes = ({
    draftsByThreadKey,
    draftThreadsByThreadKey,
  }: ReturnType<typeof useComposerDraftStore.getState>) =>
    Object.entries(draftsByThreadKey).flatMap(([key, draft]) =>
      draft.runtimeMode === null || draftThreadsByThreadKey[key]
        ? []
        : [[key, draft.runtimeMode] as const],
    );
  const heldAtom = Atom.make(heldModes(useComposerDraftStore.getState()));
  const stopReading = useComposerDraftStore.subscribe((state) =>
    appAtomRegistry.set(heldAtom, heldModes(state)),
  );
  const stopFollowing = picks.follow(heldAtom);
  return () => {
    stopReading();
    stopFollowing();
  };
}
