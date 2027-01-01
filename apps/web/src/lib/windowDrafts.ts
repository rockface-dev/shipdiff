import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  changeSavedDrafts,
  composerDraftHasUserContent,
  partializeComposerDraftStoreState,
  persistedComposerDraftHasUserContent,
  readStoredComposerDraftState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { emptyDataUrl, keepPicturesWithoutBytes } from "./keptPictures";
import { restoredFields, sentContentOf } from "./otherTabsDraft";

// A thread has one saved draft for all windows, and the last one to change it wins. So each window
// remembers the fields that were changed in it, for its own reload, where no other window sees them.
// The time of its last save stands under this key, and each field under the key with its own added.
const TYPED_KEY = "t3code:typed-in-this-window:v1";
const nameOf = (key: string) => `${TYPED_KEY}:${key}`;
/** A tab that the browser brings back after this long shows what is saved. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
/** For all windows: when the drafts of a computer were cleared, as by signing out. */
const CLEARED_KEY = "t3code:drafts-cleared-at:v1";

type SavedState = ReturnType<typeof partializeComposerDraftStoreState>;
type SavedDraft = SavedState["draftsByThreadKey"][string];
type Fields = Pick<
  ReturnType<typeof useComposerDraftStore.getState>,
  "draftsByThreadKey" | "draftThreadsByThreadKey"
>;

interface TypedField {
  /** Without content when it was emptied. Its pictures are records, their bytes stand in the browser database. */
  readonly draft: SavedDraft | null;
  /** The project, branch and so on of a thread that is not started yet. */
  readonly session?: SavedState["draftThreadsByThreadKey"][string];
  /** When it was last changed here. */
  readonly at: number;
}

/** The fields that were changed in this window. Null until the app has started. */
let typed: Map<string, TypedField> | null = null;
/** The fields at the last look. What is still the same object was not changed since. */
let looked: Fields = { draftsByThreadKey: {}, draftThreadsByThreadKey: {} };
/** Fields that a message left. Until it is answered it belongs to state/waitingMessages.ts. */
const sent = new Set<string>();

/** What a person sees in the field, or nothing. */
const contentOf = (draft: SavedDraft | null | undefined) =>
  draft && persistedComposerDraftHasUserContent(draft) ? sentContentOf(draft) : "";

/** Not the edit of a queued message, nor the files for the answer to a question. */
const isMessageField = (key: string, session: unknown) =>
  session !== undefined ||
  (!key.startsWith("queued-edit:") &&
    !key.includes(":question-") &&
    parseScopedThreadKey(key) !== null);

/** A draft that is not started has its computer in its session, any other one in its key. */
const computerOf = (key: string, session?: { readonly environmentId: string }) =>
  parseScopedThreadKey(key)?.environmentId ?? session?.environmentId;

function changedSinceLastLook(now: Fields): Set<string> {
  const keys = new Set(sent);
  for (const part of ["draftsByThreadKey", "draftThreadsByThreadKey"] as const) {
    for (const key of Object.keys({ ...looked[part], ...now[part] })) {
      if (now[part][key] !== looked[part][key]) keys.add(key);
    }
  }
  return keys;
}

/** Keeps a field, or forgets it. Full storage takes it without the screenshots of page notes, or not. */
function writeField(key: string, field?: TypedField): void {
  const withoutScreenshots = (name: string, value: unknown) =>
    name === "screenshot" ? null : value;
  for (const replacer of field ? [undefined, withoutScreenshots] : []) {
    try {
      sessionStorage.setItem(nameOf(key), JSON.stringify(field, replacer));
      return;
    } catch {}
  }
  try {
    // An older text must not come back in place of this one.
    sessionStorage.removeItem(nameOf(key));
  } catch {}
}

const writeTime = () => sessionStorage.setItem(TYPED_KEY, String(Date.now()));

function readCleared(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(CLEARED_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** Before the drafts of a computer are cleared. */
export function forgetTypedFor(environmentId: EnvironmentId): void {
  const sessions = useComposerDraftStore.getState().draftThreadsByThreadKey;
  for (const key of restoredFields) {
    // What was saved beside the text of this window goes with it.
    if (computerOf(key, sessions[key]) === environmentId) restoredFields.delete(key);
  }
}

/** After that, as it made room. A window that slept must not bring the drafts back. */
export function markCleared(environmentId: EnvironmentId): void {
  try {
    const cleared = { ...readCleared(), [environmentId]: Date.now() };
    localStorage.setItem(CLEARED_KEY, JSON.stringify(cleared));
  } catch {
    // No storage, or no room in it. The windows that are awake clear their own.
  }
}

/** What this window had before it was reloaded. Each entry goes, and is written again when it is shown. */
function takeFields(): Array<[string, TypedField]> {
  const fields: Array<[string, TypedField]> = [];
  const cleared = readCleared();
  try {
    const fresh = Date.now() - Number(sessionStorage.getItem(TYPED_KEY)) < KEEP_MS;
    for (const name of Object.keys(sessionStorage)) {
      if (!name.startsWith(nameOf(""))) continue;
      const key = name.slice(nameOf("").length);
      try {
        const field: TypedField | null = JSON.parse(sessionStorage.getItem(name) ?? "null");
        const computer = computerOf(key, field?.session);
        const gone =
          typeof field?.at !== "number" || (computer && field.at <= (cleared[computer] ?? 0));
        if (fresh && field && !gone) fields.push([key, field]);
      } catch {
        // Not written by this version.
      }
      writeField(key);
    }
  } catch {
    // No storage in this window.
  }
  return fields;
}

/**
 * After each save: a field that changed here since the one before is remembered for as long as it
 * stays so. What the app takes for saved, only loaded or sent is not. Never throws, as the save
 * itself has succeeded.
 */
export function rememberTypedHere(local: SavedState, before: SavedState | null): void {
  if (typed === null) return;
  try {
    const state = useComposerDraftStore.getState();
    const changed = changedSinceLastLook(state);
    if (changed.size === 0) return;
    for (const key of changed) {
      const draft = local.draftsByThreadKey[key];
      const session = local.draftThreadsByThreadKey[key];
      const live = state.draftsByThreadKey[key];
      const content = contentOf(draft);
      // A message on its way is saved as the draft, while its field is empty.
      const leaving = content !== "" && !composerDraftHasUserContent(live);
      const known = typed.get(key);
      const edited = content !== contentOf(before?.draftsByThreadKey[key]);
      // A field that a message left counts again once something stands in it, also one that failed.
      const mine = sent.has(key)
        ? content !== "" && !leaving
        : edited || (known !== undefined && contentOf(known.draft) === content);
      if (!leaving) sent.delete(key);
      if (!mine || !isMessageField(key, session)) {
        if (typed.delete(key)) writeField(key);
        continue;
      }
      keepPicturesWithoutBytes(live?.images ?? [], [], true);
      const attachments = (draft?.attachments ?? []).map((record) => ({
        ...record,
        dataUrl: emptyDataUrl(record.mimeType),
      }));
      const field = {
        draft: draft ? { ...draft, attachments } : null,
        ...(session && { session }),
        at: Date.now(),
      };
      typed.set(key, field);
      writeField(key, field);
    }
    looked = state;
    writeTime();
  } catch {
    // The drafts are saved. This window may forget a text that another one saves over.
  }
}

/**
 * A draft that became a thread moves into the thread's field. A text that stands there stays, unless
 * a person typed in the draft here. The draft then stays saved, and comes once the field is free.
 */
export function withoutWaitingText<S extends Fields>(
  state: S,
  key: string,
  thread: ScopedThreadRef,
): S {
  const { [key]: draft, ...draftsByThreadKey } = state.draftsByThreadKey;
  if (!typed || !composerDraftHasUserContent(draftsByThreadKey[scopedThreadKey(thread)])) {
    return state;
  }
  if (composerDraftHasUserContent(draft)) {
    if (typed.has(key) || looked.draftsByThreadKey[key] !== draft) return state;
    changeSavedDrafts((saved) => {
      const { [key]: _draft, ...drafts } = saved.draftsByThreadKey;
      const { [key]: _session, ...sessions } = saved.draftThreadsByThreadKey;
      return { ...saved, draftsByThreadKey: drafts, draftThreadsByThreadKey: sessions };
    });
  }
  return { ...state, draftsByThreadKey };
}

/** Shows a field as it was. Returns the keys that count as saved with it. */
function putInField(key: string, field: TypedField, saved: SavedDraft | undefined): string[] {
  const { draft, session } = field;
  const content = contentOf(draft);
  const same = content === contentOf(saved);
  const { getState, setState, persist } = useComposerDraftStore;
  const before = getState();
  // The field shows it already. A draft that was emptied here can be gone by now.
  if (same && (content === "" || !session)) {
    if (!session || before.draftThreadsByThreadKey[key]) typed?.set(key, field);
    return [];
  }
  const own = persist.getOptions().merge?.(
    {
      draftsByThreadKey: draft ? { [key]: draft } : {},
      draftThreadsByThreadKey: session ? { [key]: session } : {},
    },
    before,
  );
  // The saved one has the bytes of its pictures.
  const shown = (same ? before : own)?.draftsByThreadKey[key];
  if (!own || (content !== "" && !shown)) return [];
  const thread =
    session && scopeThreadRef(session.environmentId as EnvironmentId, session.threadId);
  const threadKey = thread && scopedThreadKey(thread);
  // Another window started the thread and typed on in it. Its text stays saved.
  const started =
    content !== "" &&
    threadKey !== undefined &&
    composerDraftHasUserContent(before.draftsByThreadKey[threadKey]);
  const place = started ? threadKey : key;
  setState((state) => {
    const { [key]: _draft, ...drafts } = state.draftsByThreadKey;
    const { [key]: _session, ...sessions } = state.draftThreadsByThreadKey;
    const ownSession = started ? undefined : own.draftThreadsByThreadKey[key];
    return {
      draftsByThreadKey: shown ? { ...drafts, [place]: shown } : drafts,
      // A text and its project belong together.
      draftThreadsByThreadKey: ownSession ? { ...sessions, [key]: ownSession } : sessions,
      ...(started &&
        thread && {
          promotedDraftRedirects: { ...state.promotedDraftRedirects, [key]: thread },
        }),
    };
  });
  typed?.set(place, started ? { draft, at: field.at } : field);
  // This text moved to the thread. Saved as a draft too, it would come back after it was sent.
  return started && same ? [place] : [place, key];
}

/**
 * On page start, once: every field that was changed in this window shows what it showed before the
 * reload, whatever another window saved, sent or discarded since. That is no edit: nothing is
 * written over what the other window saved until the person changes something here.
 */
export function restoreTypedHere(): void {
  if (typed !== null) return;
  typed = new Map();
  useComposerDraftStore.subscribe(({ sendingDraftsByThreadKey }) => {
    for (const key of Object.keys(sendingDraftsByThreadKey)) sent.add(key);
  });
  let saved: SavedState["draftsByThreadKey"] = {};
  try {
    saved = readStoredComposerDraftState()?.draftsByThreadKey ?? {};
  } catch {
    // What cannot be read may be another text, so this window shows its own.
  }
  for (const [key, field] of takeFields()) {
    try {
      for (const place of putInField(key, field, saved[key])) restoredFields.add(place);
    } catch {
      // Not a text that this version can read.
    }
  }
  if (restoredFields.size > 0) {
    const now = partializeComposerDraftStoreState(useComposerDraftStore.getState());
    const take = <V>(before: Readonly<Record<string, V>>, shown: Readonly<Record<string, V>>) => {
      const next = { ...before };
      for (const key of restoredFields) {
        if (shown[key] === undefined) delete next[key];
        else next[key] = shown[key];
      }
      return next;
    };
    changeSavedDrafts((before) => ({
      ...before,
      draftsByThreadKey: take(before.draftsByThreadKey, now.draftsByThreadKey),
      draftThreadsByThreadKey: take(before.draftThreadsByThreadKey, now.draftThreadsByThreadKey),
    }));
  }
  looked = useComposerDraftStore.getState();
  for (const [key, field] of typed) writeField(key, field);
  try {
    writeTime();
  } catch {
    // No storage in this window.
  }
}
