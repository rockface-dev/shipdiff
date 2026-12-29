import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Debouncer } from "@tanstack/react-pacer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { StoreApi } from "zustand";

type Answers = Record<string, PendingUserInputDraftAnswer>;
type AnswersStore = Pick<StoreApi<Record<string, Answers>>, "getState" | "setState" | "subscribe">;

/** Followed by the request's `userInputDraftKey`: one entry holds the answers to one request. */
const KEY_PREFIX = "t3code:question-answers:v1:";

const decodeAnswers = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        customAnswer: Schema.optionalKey(Schema.String),
        selectedOptionValues: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
);

let keptStore: AnswersStore | null = null;
/** Requests whose answers storage refused: what this page holds is newer than what is stored. */
const unsaved = new Set<string>();
/** Answers read from storage are not written back: that could overwrite a newer one there. */
let reading = false;

// Chromium writes local storage to disk late, so an app that is killed would lose the last words.
const desktopFlush = new Debouncer(
  () => void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined),
  { wait: 300 },
);

function storedRequestKeys(): string[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(KEY_PREFIX))
      .map((key) => key.slice(KEY_PREFIX.length));
  } catch {
    return [];
  }
}

function save(requestKey: string, answers: Answers | undefined): void {
  try {
    if (answers) localStorage.setItem(KEY_PREFIX + requestKey, JSON.stringify(answers));
    else localStorage.removeItem(KEY_PREFIX + requestKey);
    unsaved.delete(requestKey);
    desktopFlush.maybeExecute();
  } catch {
    if (answers) unsaved.add(requestKey);
  }
}

/**
 * Takes over what is stored for these requests, or `lastStored` if that is gone by now. A copy whose entry is gone stays: another tab saw
 * the question close, and only this page's own news of that says whether its words were sent.
 */
function readInto(
  store: AnswersStore,
  requestKeys: ReadonlyArray<string>,
  lastStored: string | null = null,
): void {
  const answers = { ...store.getState() };
  try {
    for (const requestKey of requestKeys) {
      const stored = decodeAnswers(localStorage.getItem(KEY_PREFIX + requestKey) ?? lastStored);
      if (Option.isSome(stored)) answers[requestKey] = stored.value;
    }
  } catch {
    return;
  }
  reading = true;
  try {
    store.setState(answers, true);
  } finally {
    reading = false;
  }
}

/**
 * Keeps answers that were not sent yet in the browser's storage until the store drops them, which
 * it does when their question closes. Other tabs take over what is typed here, so none of them
 * hands an older text back when the question closes unanswered.
 */
export function keepAnswersOverReload(store: AnswersStore): void {
  keptStore = store;
  readInto(store, storedRequestKeys());
  store.subscribe((answers, previous) => {
    if (reading) return;
    for (const requestKey of new Set([...Object.keys(answers), ...Object.keys(previous)])) {
      // A moved caret makes a new copy of the same words. Saving it could bring back an entry
      // that another tab removed.
      if (JSON.stringify(answers[requestKey]) === JSON.stringify(previous[requestKey])) continue;
      save(requestKey, answers[requestKey]);
    }
  });
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  // Storage events fire only for other tabs' writes.
  window.addEventListener("storage", ({ key, newValue }) => {
    if (!key?.startsWith(KEY_PREFIX)) return;
    const requestKey = key.slice(KEY_PREFIX.length);
    if (!unsaved.has(requestKey)) readInto(store, [requestKey], newValue);
  });
}

/** Removing a computer removes the answers to its agents, as it does its message drafts. */
export function clearKeptAnswersEnvironment(environmentId: EnvironmentId): void {
  const prefix = `${JSON.stringify([environmentId]).slice(0, -1)},`;
  const stays = (requestKey: string) => !requestKey.startsWith(prefix);
  keptStore?.setState(
    (answers) => Object.fromEntries(Object.entries(answers).filter(([key]) => stays(key))),
    true,
  );
  for (const key of storedRequestKeys()) if (!stays(key)) save(key, undefined);
}
