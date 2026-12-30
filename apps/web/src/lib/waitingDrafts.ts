import type { readStoredComposerDrafts } from "../composerDraftStore";

/** Where state/waitingMessages.ts keeps each message that left its field, until it is answered. */
export const WAITING_KEY_PREFIX = "t3code:waiting-message:v1:";

type SavedDraft = ReturnType<typeof readStoredComposerDrafts>[number];

/** The drafts of these messages. Often nothing else names their pictures and files. */
export function readWaitingDrafts(): SavedDraft[] {
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(WAITING_KEY_PREFIX))
    .flatMap((key) => {
      const waiting: { readonly draft?: SavedDraft } | null = JSON.parse(
        localStorage.getItem(key) ?? "null",
      );
      return waiting?.draft ?? [];
    });
}
