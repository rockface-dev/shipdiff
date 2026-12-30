import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./atom-registry";

/** The words of a queued message's edit that was thrown away, per thread, until the person closes it. */
export const discardedEditsAtom = Atom.make<Readonly<Record<string, string>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:discarded-edits"),
);

/** Keeps the words to be copied. False when there are none: a file is released with the edit. */
export function keepDiscardedEdit(threadKey: string, text: string): boolean {
  const words = replaceComposerContextReferences(text, ({ label }) => label).trim();
  if (words === "") return false;
  const kept = appAtomRegistry.get(discardedEditsAtom);
  const earlier = kept[threadKey];
  appAtomRegistry.set(discardedEditsAtom, {
    ...kept,
    [threadKey]: earlier === undefined ? words : `${earlier}\n\n${words}`,
  });
  return true;
}

export function forgetDiscardedEdit(threadKey: string): void {
  const { [threadKey]: _words, ...rest } = appAtomRegistry.get(discardedEditsAtom);
  appAtomRegistry.set(discardedEditsAtom, rest);
}
