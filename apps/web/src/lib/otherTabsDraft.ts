import {
  persistedComposerDraftHasUserContent,
  type readStoredComposerDraftState,
} from "../composerDraftStore";

type SavedDrafts = NonNullable<
  ReturnType<typeof readStoredComposerDraftState>
>["draftsByThreadKey"];
type SavedDraft = SavedDrafts[string];

export const NOT_CONTENT = new Set([
  "modelSelectionByProvider",
  "activeProvider",
  "modelSelectionExplicit",
  "runtimeMode",
  "interactionMode",
  "previewUrl",
  "persistedAttachments",
  "nonPersistedImageIds",
  "movedFromDraftKey",
]);
/** Bytes, and where an upload went. Two tabs with the same message differ in them. */
const STORED_WITH_CONTENT = new Set(["dataUrl", "screenshot", "attachmentId", "environmentId"]);

/** What was sent, however its pictures and files are stored. */
export function sentContentOf(draft: SavedDraft | undefined): string {
  return JSON.stringify(draft, (key, value: unknown) =>
    NOT_CONTENT.has(key) || STORED_WITH_CONTENT.has(key) ? undefined : value,
  );
}

/** A save of this tab can carry a picture that another one added, so a picture tells only by itself. */
function ownContentOf(draft: SavedDraft | undefined): string {
  const rest = draft && { ...draft, attachments: [] };
  return sentContentOf(rest && persistedComposerDraftHasUserContent(rest) ? rest : draft);
}

/**
 * The merged drafts, with every text that another tab saved in a field that is empty here. Sending
 * or clearing takes away what this tab had there, never what it has not seen. Loading can complete
 * a draft, so `read` has them as they stood in the storage then.
 */
export function keepOtherTabsText(
  merged: SavedDrafts,
  stored: SavedDrafts,
  local: SavedDrafts,
  baseline: SavedDrafts,
  read: SavedDrafts | undefined,
): SavedDrafts {
  const holdsText = (draft: SavedDraft | undefined) =>
    draft !== undefined && persistedComposerDraftHasUserContent(draft);
  const kept = Object.entries(stored).filter(([key, other]) => {
    if (!holdsText(other) || holdsText(local[key])) return false;
    const seen = holdsText(baseline[key]) ? [baseline[key], read?.[key]] : [];
    return !seen.some((draft) => ownContentOf(draft) === ownContentOf(other));
  });
  return { ...merged, ...Object.fromEntries(kept) };
}
