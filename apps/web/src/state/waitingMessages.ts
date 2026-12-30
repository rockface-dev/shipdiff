import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Atom from "effect/reactivity/Atom";
import { getMessages, msg } from "gt-react";

import { hasPendingKeys } from "../components/chat/pendingKeys";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  changeSavedDrafts,
  composerDraftHasUserContent,
  type ComposerThreadTarget,
  composerTargetKey,
  DraftId,
  partializeComposerDraftStoreState,
  persistedComposerDraftHasUserContent,
  readStoredComposerDraftState,
  resolveComposerDraftKey,
  restoreFailedDraftThread,
  useComposerDraftStore,
} from "../composerDraftStore";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { keepPicturesWithoutBytes, recordEveryPicture } from "../lib/keptPictures";
import { appAtomRegistry } from "../rpc/atomRegistry";

const KEY_PREFIX = "t3code:waiting-message:v1:";
const KEEP_MS = 30 * 24 * 60 * 60_000;
const LATE_ARRIVAL_MS = 2 * 60_000;
/**
 * How long a tab that is being reloaded may take to ask for its message again. It needs the app's
 * scripts for that, not yet a server: seconds on a slow machine. Too long only shows the text later.
 */
const RELOAD_MS = 10_000;
/** Characters that all waiting messages together may hold before a new one loses its pictures. */
const MAX_WITH_PICTURES = 1_000_000;
const NOT_CONTENT = new Set([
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

type SavedDraft = ReturnType<typeof partializeComposerDraftStoreState>["draftsByThreadKey"][string];
type ThreadStateAtom = (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadState>;

/** A message that left the composer and that no server has confirmed yet. */
interface WaitingMessage {
  readonly messageId: MessageId;
  readonly threadRef: ScopedThreadRef;
  readonly draftKey: string;
  /** The highest item number seen in the thread before this message. */
  readonly lastOrdinal: number | null;
  readonly sentAt: number;
  readonly draft: SavedDraft;
  /** Every thread it was sent to, when it went to several models at once. */
  readonly starts?: ReadonlyArray<ThreadStart>;
}

/** One thread that a message for several models starts. */
interface ThreadStart {
  readonly messageId: MessageId;
  readonly threadRef: ScopedThreadRef;
}

function userMessageIds(thread: OrchestrationV2ThreadProjection): string[] {
  return [
    ...thread.turnItems.flatMap((item) => (item.type === "user_message" ? [item.messageId] : [])),
    ...thread.messages.flatMap((message) => (message.role === "user" ? [message.id] : [])),
    ...thread.runs.map((run) => run.userMessageId),
  ];
}

const readDrafts = () => useComposerDraftStore.getState();

const waitingKeys = () => Object.keys(localStorage).filter((key) => key.startsWith(KEY_PREFIX));

function readWaitingMessage(key: string): WaitingMessage | null {
  try {
    const waiting = JSON.parse(localStorage.getItem(key) ?? "null") as WaitingMessage | null;
    if (waiting !== null && Date.now() - waiting.sentAt < KEEP_MS) return waiting;
    localStorage.removeItem(key);
  } catch {
    // Storage that cannot be read has nothing to give back.
  }
  return null;
}

function forgetWaitingMessage(messageId: MessageId): void {
  try {
    localStorage.removeItem(KEY_PREFIX + messageId);
  } catch {
    // It expires, and a message the server has is never shown.
  }
}

function savedFormOf(
  state: ReturnType<typeof readDrafts>,
  draftKey: string,
  draft: ReturnType<typeof readDrafts>["draftsByThreadKey"][string],
): SavedDraft | undefined {
  return partializeComposerDraftStoreState({
    ...state,
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    sendingDraftsByThreadKey: { [draftKey]: draft },
  }).draftsByThreadKey[draftKey];
}

/** Whether the message is now in storage, if need be without its pictures. */
function saveWaitingMessage(
  messageId: MessageId,
  threadRef: ScopedThreadRef,
  thread: EnvironmentThreadState | null,
  fanout?: { readonly target: ComposerThreadTarget; readonly starts: ReadonlyArray<ThreadStart> },
): boolean {
  const state = useComposerDraftStore.getState();
  const draftKey = resolveComposerDraftKey(state, fanout?.target ?? threadRef);
  const sent = draftKey === null ? undefined : state.sendingDraftsByThreadKey[draftKey];
  if (draftKey === null || !sent) return false;
  const draft = savedFormOf(state, draftKey, sent);
  if (!draft) return false;
  const waiting: WaitingMessage = {
    messageId,
    threadRef,
    draftKey,
    lastOrdinal: Option.match(thread?.data ?? Option.none(), {
      onNone: () => null,
      onSome: ({ turnItems }) =>
        turnItems.reduce<number | null>((last, { ordinal }) => Math.max(last ?? 0, ordinal), null),
    }),
    sentAt: Date.now(),
    draft,
    ...(fanout && { starts: fanout.starts }),
  };
  // Nobody sees what waits here, so its pictures take little room, and the text is kept without.
  const withoutPictures: SavedDraft = {
    ...draft,
    attachments: recordEveryPicture(sent, []),
    ...(draft.previewAnnotations && {
      previewAnnotations: draft.previewAnnotations.map((note) => ({ ...note, screenshot: null })),
    }),
  };
  for (const kept of [draft, withoutPictures]) {
    try {
      const saved = JSON.stringify({ ...waiting, draft: kept });
      const total = waitingKeys().reduce(
        (sum, key) =>
          key === KEY_PREFIX + messageId ? sum : sum + (localStorage.getItem(key)?.length ?? 0),
        saved.length,
      );
      if (kept === draft && total > MAX_WITH_PICTURES) continue;
      keepPicturesWithoutBytes(sent.images, kept.attachments);
      localStorage.setItem(KEY_PREFIX + messageId, saved);
      return true;
    } catch {}
  }
  return false;
}

/**
 * Runs `use` once no other page holds the message. The page that sends it does until it is
 * answered or closed, so a second tab never gives back a text that may still arrive.
 */
function holdMessage(messageId: MessageId, use: () => Promise<void>): Promise<void> {
  // Browsers offer locks to https and localhost pages only.
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? locks.request(KEY_PREFIX + messageId, use) : use();
}

/** A send must also work without `Promise.withResolvers`, which Safari before 17.4 lacks. */
function makeSignal<T = void>() {
  let give!: (value: T) => void;
  const given = new Promise<T>((resolve) => {
    give = resolve;
  });
  return { given, give };
}

/** Keeps what the composer sends in storage from the moment it leaves until the server answers. */
export function keepUntilAnswered<
  W extends {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly threadId: ThreadId;
      readonly message: { readonly messageId: MessageId };
      readonly onSent?: () => void;
    };
  },
  A,
  E,
>(command: AtomCommand<W, A, E>, threadStateAtom: ThreadStateAtom): AtomCommand<W, A, E> {
  return {
    label: command.label,
    run: (registry, target) => {
      const { onSent, message, threadId } = target.input;
      if (onSent === undefined) return command.run(registry, target);
      const threadRef = scopeThreadRef(target.environmentId, threadId);
      const answered = makeSignal();
      return command
        .run(registry, {
          ...target,
          input: {
            ...target.input,
            onSent: () => {
              // Before other tabs hear of the message: they wait for this one to let go of it.
              void holdMessage(message.messageId, () => answered.given);
              const written = saveWaitingMessage(
                message.messageId,
                threadRef,
                registry.get(threadStateAtom(threadRef)),
              );
              // Storage that refuses it leaves the message to the saved draft until the answer.
              if (written) onSent();
            },
          },
        } as W)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              forgetWaitingMessage(message.messageId);
              answered.give();
            }),
          ),
        );
    },
  };
}

/**
 * The same for a text that starts one thread per model. `starting` goes with each start and `done`
 * with each model that is through, also one that was skipped. `sent` ends once every start is
 * written down. Storage that refuses that leaves the text to the saved draft until `answered`.
 */
export function keepFanoutUntilAnswered<Model>(
  target: ComposerThreadTarget,
  models: ReadonlyArray<Model>,
) {
  const starts: ThreadStart[] = [];
  const open = new Set(models);
  let written = false;
  const sent = makeSignal();
  const answered = makeSignal();
  const done = (model: Model) => {
    open.delete(model);
    if (open.size === 0 && written) sent.give();
  };
  return {
    sent: sent.given,
    done,
    starting: (model: Model, start: ThreadStart) => {
      starts.push(start);
      const [{ messageId, threadRef }] = starts as [ThreadStart];
      if (starts.length === 1) void holdMessage(messageId, () => answered.given);
      written = saveWaitingMessage(messageId, threadRef, null, { target, starts });
      if (!written) forgetWaitingMessage(messageId);
      done(model);
    },
    answered: () => {
      if (starts[0]) forgetWaitingMessage(starts[0].messageId);
      sent.give();
      answered.give();
    },
  };
}

type Answer = "arrived" | "missing" | "archived" | "no-thread" | "unknown";

function answerOf(state: EnvironmentThreadState, waiting: WaitingMessage): Answer | null {
  if (state.status === "deleted") return "no-thread";
  const thread = Option.getOrNull(state.data);
  if (state.status !== "live" || thread === null) return null;
  if (userMessageIds(thread).includes(waiting.messageId)) return "arrived";
  if (!coversSend(state.history, waiting.lastOrdinal)) return "unknown";
  // Nobody looks at the field of an archived thread, so its message is offered for copying too.
  return thread.thread.archivedAt === null ? "missing" : "archived";
}

/**
 * Whether everything since the send is loaded. The server numbers a new message after all the
 * thread's items, and the newest seam is where its unbroken end starts. A single run or item from
 * before the send proves nothing: the server adds some that lie outside of what it loads.
 */
function coversSend(history: EnvironmentThreadState["history"], lastOrdinal: number | null) {
  const seam = history.gaps?.at(-1) ?? history.topSeam;
  if (seam === undefined) return !history.hasMoreHistory;
  return lastOrdinal !== null && seam.ordinal <= lastOrdinal;
}

/**
 * The next answer that `accept` takes, or null when `until` comes first. Several threads answer
 * together once each has: with one word when they agree, and else nobody can tell.
 */
function nextAnswer(
  waiting: WaitingMessage,
  threadStateAtom: ThreadStateAtom,
  accept: (answer: Answer) => boolean,
  until?: Promise<void>,
): Promise<Answer | null> {
  const next = makeSignal<Answer | null>();
  const starts: ReadonlyArray<ThreadStart> = waiting.starts ?? [waiting];
  const answers = starts.map((): Answer | null => null);
  const stops = starts.map((start, index) =>
    appAtomRegistry.subscribe(
      threadStateAtom(start.threadRef),
      (state) => {
        answers[index] = answerOf(state, { ...waiting, ...start });
        const [first = null] = answers;
        if (first === null || answers.includes(null)) return;
        const answer = answers.every((other) => other === first) ? first : "unknown";
        if (accept(answer)) next.give(answer);
      },
      { immediate: true },
    ),
  );
  void until?.then(() => next.give(null));
  return next.given.finally(() => stops.forEach((stop) => stop()));
}

/** The record with this value under the key, or without the key. */
function withEntry<V>(record: Readonly<Record<string, V>>, key: string, value?: V) {
  const { [key]: _before, ...rest } = record;
  return value === undefined ? rest : { ...rest, [key]: value };
}

/**
 * Whether another tab saved something else for the message's thread, which this tab does not show
 * and would write over. A new thread that exists by now has its text under its own key.
 */
function holdsNewerText({ draftKey, threadRef, draft }: WaitingMessage): boolean {
  try {
    const saved = readStoredComposerDraftState()?.draftsByThreadKey ?? {};
    return [draftKey, composerTargetKey(threadRef)].some((key) => {
      const other = saved[key];
      return (
        other !== undefined &&
        persistedComposerDraftHasUserContent(other) &&
        sentContentOf(other) !== sentContentOf(draft)
      );
    });
  } catch {
    // What cannot be read may be there.
    return true;
  }
}

/** Puts the message into its field, and says which. Null when something else stands there. */
function putBack(waiting: WaitingMessage): ComposerThreadTarget | null {
  const { messageId, threadRef, draftKey, draft } = waiting;
  const store = useComposerDraftStore;
  const session = store.getState().draftThreadsByThreadKey[draftKey];
  const target: ComposerThreadTarget = session ? DraftId.make(draftKey) : threadRef;
  if (
    hasPendingKeys(composerTargetKey(target)) ||
    composerDraftHasUserContent(store.getState().getComposerDraft(target)) ||
    holdsNewerText(waiting)
  ) {
    return null;
  }
  if (session) {
    restoreFailedDraftThread(DraftId.make(draftKey), session, session.threadId);
    // The tab that sent it saved the draft as started. This one may never have known, and the next
    // save has to say that it is unsent all the same.
    changeSavedDrafts((saved) => ({
      ...saved,
      draftThreadsByThreadKey: withEntry(saved.draftThreadsByThreadKey, draftKey),
    }));
  }
  // Moving it from a draft of its own takes the content alone, never the settings it had.
  const source = DraftId.make(`waiting:${messageId}`);
  const loaded = store.persist
    .getOptions()
    .merge?.({ draftsByThreadKey: { [source]: draft } }, store.getState()).draftsByThreadKey[
    source
  ];
  if (!loaded) return null;
  store.setState((state) => ({
    draftsByThreadKey: { ...state.draftsByThreadKey, [source]: loaded },
  }));
  store.getState().moveComposerContent(source, target);
  store.setState((state) => {
    const { [source]: _moved, ...draftsByThreadKey } = state.draftsByThreadKey;
    return { draftsByThreadKey };
  });
  return target;
}

/** What the person sees of a draft. Settings and how its pictures are stored do not count. */
function contentOf(draft: unknown): string {
  return JSON.stringify(draft, (key, value: unknown) => (NOT_CONTENT.has(key) ? undefined : value));
}

/**
 * The network can still deliver what the closed page had handed to it. The text put back is then
 * taken out again, once, unless anything about it was changed since.
 */
async function takeBackOnArrival(
  waiting: WaitingMessage,
  threadStateAtom: ThreadStateAtom,
  target: ComposerThreadTarget,
): Promise<void> {
  const given = contentOf(readDrafts().getComposerDraft(target));
  // A draft whose thread turns up after all moves its text to the thread's own field.
  const findGiven = () =>
    [target, waiting.threadRef].find(
      (place) =>
        contentOf(readDrafts().getComposerDraft(place)) === given &&
        !hasPendingKeys(composerTargetKey(place)),
    );
  const over = makeSignal();
  const timer = setTimeout(over.give, LATE_ARRIVAL_MS);
  const stop = useComposerDraftStore.subscribe(() => {
    if (findGiven() === undefined) over.give();
  });
  const arrived = await nextAnswer(
    waiting,
    threadStateAtom,
    (answer) => answer === "arrived",
    over.given,
  );
  clearTimeout(timer);
  stop();
  const place = arrived === null ? undefined : findGiven();
  if (place !== undefined) readDrafts().clearComposerContent(place);
}

/**
 * Offers the text for copying until the person copied it, closed the notice, or it arrived. A notice
 * that cannot tell also ends with the first answer that can, and returns it.
 */
async function offerCopy(
  waiting: WaitingMessage,
  threadStateAtom: ThreadStateAtom,
  answer: Answer,
): Promise<Answer | null> {
  const text = waiting.draft.prompt;
  const m = await getMessages();
  const closed = makeSignal();
  const toastId = toastManager.add({
    ...stackedThreadToast({
      type: "error",
      title:
        answer === "missing" || answer === "archived"
          ? m(msg("Message not sent"))
          : m(msg("Message may not have been sent")),
      description:
        answer === "no-thread"
          ? [m(msg("This thread is no longer available")), text.trim()].filter(Boolean).join(": ")
          : answer === "missing"
            ? m(msg("Your new draft was kept. Copy the failed message to send it again."))
            : text,
      timeout: 0,
      data: { hideCopyButton: true },
      ...(text.trim().length > 0
        ? {
            actionProps: {
              children: m(msg("Copy message")),
              onClick: () => {
                void writeTextToClipboard(text).then(
                  () => toastManager.close(toastId),
                  () => undefined,
                );
              },
            },
          }
        : {}),
    }),
    onClose: () => closed.give(),
  });
  // A thread that is gone is asked for again and again while somebody watches it.
  const watched = makeSignal();
  void closed.given.then(watched.give);
  const timer = answer === "no-thread" ? setTimeout(watched.give, LATE_ARRIVAL_MS) : undefined;
  const later = await nextAnswer(
    waiting,
    threadStateAtom,
    (next) => next === "arrived" || (answer === "unknown" && next !== "unknown"),
    watched.given,
  );
  clearTimeout(timer);
  if (later !== null) toastManager.close(toastId);
  else await closed.given;
  return later;
}

async function giveBack(messageId: MessageId, threadStateAtom: ThreadStateAtom): Promise<void> {
  const waiting = readWaitingMessage(KEY_PREFIX + messageId);
  if (waiting === null) return;
  let answer = await nextAnswer(waiting, threadStateAtom, () => true);
  while (answer !== null && answer !== "arrived") {
    const isDraft = readDrafts().draftThreadsByThreadKey[waiting.draftKey] !== undefined;
    const target =
      answer === "missing" || answer === "archived" || (answer === "no-thread" && isDraft)
        ? putBack(waiting)
        : null;
    if (target !== null) {
      void takeBackOnArrival(waiting, threadStateAtom, target);
      // Its field keeps it from here on. A reload while the notice stands must not put it back again.
      forgetWaitingMessage(messageId);
      if (answer !== "archived") return;
    }
    answer = await offerCopy(waiting, threadStateAtom, answer);
  }
  forgetWaitingMessage(messageId);
}

/** What was sent, however its pictures and files are stored. */
function sentContentOf(draft: SavedDraft | undefined): string {
  return JSON.stringify(draft, (key, value: unknown) =>
    NOT_CONTENT.has(key) || STORED_WITH_CONTENT.has(key) ? undefined : value,
  );
}

/**
 * Empties a field whose text another tab sent. That is no edit of this tab: its next save must not
 * take away what the other tab has typed or put back there since.
 */
function clearFieldSentElsewhere(target: ComposerThreadTarget, key: string): void {
  readDrafts().clearComposerContent(target);
  const now = partializeComposerDraftStoreState(readDrafts());
  changeSavedDrafts((saved) => ({
    ...saved,
    draftsByThreadKey: withEntry(saved.draftsByThreadKey, key, now.draftsByThreadKey[key]),
    draftThreadsByThreadKey: withEntry(
      saved.draftThreadsByThreadKey,
      key,
      now.draftThreadsByThreadKey[key],
    ),
  }));
}

/**
 * Gives the message back once the tab that sent it is closed. A tab that is only reloaded lets go of
 * it as well and asks again when it is loaded. It goes first, however often that happens.
 */
async function giveBackOnceClosed(
  messageId: MessageId,
  threadStateAtom: ThreadStateAtom,
  reloadMs: number,
): Promise<void> {
  const key = KEY_PREFIX + messageId;
  const { locks } = navigator;
  let closed = false;
  while (!closed) {
    await locks.request(key, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, reloadMs));
    closed = await locks.request(key, { ifAvailable: true }, async (lock) => {
      if (lock !== null) await giveBack(messageId, threadStateAtom);
      return lock !== null;
    });
  }
}

/**
 * A second tab that shows the same unsent text would send it again. When another tab sends exactly
 * what stands in a field here, the field is emptied. Should that tab close before the answer, the
 * message is given back here, as on page start. Without locks nobody can tell, so the text stays.
 */
function followOtherTabs(threadStateAtom: ThreadStateAtom, reloadMs: number): void {
  window.addEventListener("storage", ({ key, newValue }) => {
    if (!key?.startsWith(KEY_PREFIX) || newValue === null || !navigator.locks) return;
    // Not what stands there now: a quick answer has taken it away again.
    const { draft, draftKey, messageId, threadRef } = JSON.parse(newValue) as WaitingMessage;
    const state = readDrafts();
    const shown = state.draftsByThreadKey[draftKey];
    const target = state.draftThreadsByThreadKey[draftKey] ? DraftId.make(draftKey) : threadRef;
    if (
      !shown ||
      !composerDraftHasUserContent(shown) ||
      hasPendingKeys(composerTargetKey(target)) ||
      sentContentOf(savedFormOf(state, draftKey, shown)) !== sentContentOf(draft)
    ) {
      return;
    }
    clearFieldSentElsewhere(target, draftKey);
    void giveBackOnceClosed(messageId, threadStateAtom, reloadMs);
  });
}

/** On page start: a message the closed page sent, and that its thread lacks, goes back to its field. */
export function restoreWaitingMessages(
  threadStateAtom: ThreadStateAtom,
  reloadMs = RELOAD_MS,
): void {
  followOtherTabs(threadStateAtom, reloadMs);
  let keys: string[];
  try {
    keys = waitingKeys();
  } catch {
    return;
  }
  for (const key of keys) {
    const messageId = readWaitingMessage(key)?.messageId;
    if (messageId) void holdMessage(messageId, () => giveBack(messageId, threadStateAtom));
  }
}
