import * as Equal from "effect/Equal";

import {
  persistedComposerDraftHasUserContent,
  type readStoredComposerDraftState,
} from "../composerDraftStore";

type SavedState = NonNullable<ReturnType<typeof readStoredComposerDraftState>>;
type SavedDrafts = SavedState["draftsByThreadKey"];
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

/** Fields that show this tab's own text since the page started. What was read then is another tab's. */
export const restoredFields = new Set<string>();

const holdsText = (draft: SavedDraft | undefined) =>
  draft !== undefined && persistedComposerDraftHasUserContent(draft);

/** A save of this tab can carry a picture that another one added, so a picture tells only by itself. */
function ownContentOf(draft: SavedDraft | undefined): string {
  const rest = draft && { ...draft, attachments: [] };
  return sentContentOf(rest && persistedComposerDraftHasUserContent(rest) ? rest : draft);
}

/** Whether the text of a field is another one than this tab had there. A setting is no text. */
const isChangedHere = (key: string, local: SavedDrafts, baseline: SavedDrafts) =>
  holdsText(local[key]) && sentContentOf(local[key]) !== sentContentOf(baseline[key]);

/**
 * Whether a saved text is one that this tab has not seen. Loading can complete a draft, so `read` has
 * them as they stood in the storage then.
 */
function isFromOtherTab(
  key: string,
  stored: SavedDrafts,
  baseline: SavedDrafts,
  read: SavedDrafts | undefined,
): boolean {
  if (!holdsText(stored[key])) return false;
  const loaded = restoredFields.has(key) ? undefined : read?.[key];
  const seen = holdsText(baseline[key]) ? [baseline[key], loaded] : [];
  return !seen.some((draft) => ownContentOf(draft) === ownContentOf(stored[key]));
}

/**
 * The merged drafts, with every text that another tab saved in a field that is empty here. Sending
 * or clearing takes away what this tab had there, never what it has not seen. A setting that changes
 * here, also by the app itself, takes no text along either.
 */
export function keepOtherTabsText(
  merged: SavedDrafts,
  stored: SavedDrafts,
  local: SavedDrafts,
  baseline: SavedDrafts,
  read: SavedDrafts | undefined,
): SavedDrafts {
  const kept = Object.entries(stored).filter(
    ([key]) => !isChangedHere(key, local, baseline) && isFromOtherTab(key, stored, baseline, read),
  );
  return { ...merged, ...Object.fromEntries(kept) };
}

/** Where a text goes: all that is set in a session but its two settings. */
const placeOf = (session: SavedState["draftThreadsByThreadKey"][string]) =>
  Object.fromEntries(
    Object.entries(session).filter(
      ([name, value]) => value != null && name !== "runtimeMode" && name !== "interactionMode",
    ),
  );

/**
 * The merged drafts, in which the text of a thread that is not started keeps its project: nobody can
 * open it without, and with that of another tab it would go to the wrong place. A text that changed
 * here takes this tab's project along, and one of another tab that tab's. Where both have the same
 * text, a setting that changes here does not move it back from where the other tab moved it.
 */
export function keepProjectsOfTexts(
  merged: SavedState,
  stored: SavedState,
  local: SavedState,
  baseline: SavedState,
  read: SavedDrafts | undefined,
): SavedState {
  const sessions = { ...merged.draftThreadsByThreadKey };
  for (const [key, draft] of Object.entries(merged.draftsByThreadKey)) {
    if (!holdsText(draft)) continue;
    const mine = local.draftThreadsByThreadKey[key];
    const other = stored.draftThreadsByThreadKey[key];
    const before = baseline.draftThreadsByThreadKey[key];
    let session = sessions[key] ?? other ?? mine;
    if (isChangedHere(key, local.draftsByThreadKey, baseline.draftsByThreadKey)) {
      session = mine ?? session;
    } else if (isFromOtherTab(key, stored.draftsByThreadKey, baseline.draftsByThreadKey, read)) {
      session = other ?? session;
    } else if (mine && other && before && !Equal.equals(mine, before)) {
      const { runtimeMode, interactionMode } = mine;
      if (Equal.equals(placeOf(mine), placeOf(before))) {
        session = { ...other, runtimeMode, interactionMode };
      }
    }
    if (session) sessions[key] = session;
  }
  return { ...merged, draftThreadsByThreadKey: sessions };
}
