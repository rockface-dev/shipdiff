import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { type M, msg } from "gt-react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";

/**
 * Reads the words of an edit that may be thrown away, and offers them on the notice that says so. A
 * chip becomes its name: what it stood for is released with the edit.
 */
export function discardedEditCopy(editTarget: ComposerThreadTarget, m: M) {
  const prompt = useComposerDraftStore.getState().getComposerDraft(editTarget)?.prompt ?? "";
  const words = replaceComposerContextReferences(prompt, ({ label }) => label).trim();
  return (copied: () => void) =>
    words === ""
      ? {}
      : {
          // The notice holds the only trace of the words, so it stays until they are copied.
          timeout: 0,
          actionProps: {
            children: m(msg("Copy message")),
            onClick: () => {
              void writeTextToClipboard(words).then(copied, () => undefined);
            },
          },
        };
}
