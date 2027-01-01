import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { trimMessageText } from "@t3tools/shared/model";
import * as Option from "effect/Option";
import type * as Atom from "effect/reactivity/Atom";
import { getMessages, msg } from "gt-react";

import { hasPendingKeys } from "../components/chat/pendingKeys";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  changeSavedDrafts,
  composerDraftHasUserContent,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  composerTargetKey,
  DraftId,
  partializeComposerDraftStoreState,
  persistedComposerDraftHasUserContent,
  readStoredComposerDraftState,
  resolveComposerDraftKey,
  restoreFailedDraftThread,
  saveDraftsNow,
  useComposerDraftStore,
} from "../composerDraftStore";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { keepPicturesWithoutBytes, recordEveryPicture } from "../lib/keptPictures";
import { NOT_CONTENT, sentContentOf } from "../lib/otherTabsDraft";
import { WAITING_KEY_PREFIX as KEY_PREFIX } from "../lib/waitingDrafts";
import { restoreTypedHere } from "../lib/windowDrafts";
import { appAtomRegistry } from "../rpc/atomRegistry";

const KEEP_MS = 30 * 24 * 60 * 60_000;
const LATE_ARRIVAL_MS = 2 * 60_000;
/**
 * How long a tab that is being reloaded may take to ask for its message again. It needs the app's
 * scripts for that, not yet a server: seconds on a slow machine. Too long only shows the text later.
 */
const RELOAD_MS = 10_000;
/** Characters that all waiting messages together may hold before a new one loses its pictures. */
const MAX_WITH_PICTURES = 1_000_000;
/**
 * Stands in a message's place for a moment before that goes, when a field shows the message again.
 * One that just goes was answered. It is shorter than any message, so full storage takes it too.
 */
const BACK = JSON.stringify({ back: true });
/** Messages that a field of this page shows again. Another tab that writes one down did not send it. */
const shownAgain = new Set<MessageId>();
/** The message that this page sent last into each thread. */
const lastSent = new Map<ThreadId, MessageId>();
/** Sends of this page that have not ended, by the field that a failed one comes back to. */
const ownSends = new Map<string, Promise<void>>();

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
  /** The person changed it since it failed, so the server cannot have it as it is. */
  readonly changed?: true;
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

/** The message is in its field again, here and in every other tab whose field is empty. */
function leaveToField(messageId: MessageId): void {
  shownAgain.add(messageId);
  // The saved draft has it before its entry goes. An older text there would pass for a newer one.
  const saved = saveDraftsNow() === "saved";
  try {
    localStorage.setItem(KEY_PREFIX + messageId, BACK);
  } catch {
    // The other tabs stay as they are.
  }
  forgetWaitingMessage(messageId);
  // Full storage has room again without the entry.
  if (!saved) saveDraftsNow();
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

/** Nobody sees what waits in storage, so its pictures can stand elsewhere and take little room. */
function withoutPictureBytes(draft: SavedDraft, shown: ComposerThreadDraftState): SavedDraft {
  return {
    ...draft,
    attachments: recordEveryPicture(shown, []),
    ...(draft.previewAnnotations && {
      previewAnnotations: draft.previewAnnotations.map((note) => ({ ...note, screenshot: null })),
    }),
  };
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
  for (const kept of [draft, withoutPictureBytes(draft, sent)]) {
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

/**
 * Writes down what Enter took out of the composer, as the next text takes its place in the saved
 * draft. The returned function ends that, for a failed message only once its field is empty if
 * another tab saved over it, or once `offer`'s notice, the only place left, is closed or `copied`.
 */
export function keepFromEnter(
  messageId: MessageId,
  threadRef: ScopedThreadRef,
  threadStateAtom: ThreadStateAtom,
) {
  const ended = makeSignal();
  let offered: Promise<void> | undefined;
  let noticeId: string | undefined;
  lastSent.set(threadRef.threadId, messageId);
  // Before other tabs hear of the message: they wait for this one to let go of it.
  void holdMessage(messageId, () => ended.given);
  saveWaitingMessage(messageId, threadRef, appAtomRegistry.get(threadStateAtom(threadRef)));
  const field = resolveComposerDraftKey(readDrafts(), threadRef) ?? composerTargetKey(threadRef);
  const over = makeSignal();
  ownSends.set(field, over.given);
  const end = () => {
    ownSends.delete(field);
    over.give();
    const waiting = readWaitingMessage(KEY_PREFIX + messageId);
    if (waiting !== null && showsMessage(waiting)) {
      if (isSavedOver(waiting)) return void forgetOnceEmpty(waiting).then(ended.give);
      leaveToField(messageId);
    } else if (offered !== undefined) {
      return void offered.then(() => {
        forgetWaitingMessage(messageId);
        ended.give();
      });
    } else forgetWaitingMessage(messageId);
    ended.give();
  };
  const offer = (notice: Parameters<typeof toastManager.add>[0]) => {
    const closed = makeSignal();
    offered = closed.given;
    noticeId = toastManager.add({ ...notice, onClose: () => closed.give() });
  };
  // Pasted and sent again, it would come back after a reload as if it had never been sent.
  const copied = () => {
    if (noticeId !== undefined) toastManager.close(noticeId);
  };
  return Object.assign(end, { offer, copied });
}

/** Whether a restart holds the message that this page sent last, as its run had not begun. */
export function holdsLastSent(runs: OrchestrationV2ThreadProjection["runs"] | undefined): boolean {
  return (runs ?? []).some(
    ({ queueHeld, status, threadId, userMessageId }) =>
      status === "queued" && queueHeld === true && lastSent.get(threadId) === userMessageId,
  );
}

/** Writes a message down as its field shows it now, for as long as no tab is done with it. */
function writeEdited(waiting: WaitingMessage, shown: ComposerThreadDraftState): void {
  const key = KEY_PREFIX + waiting.messageId;
  const saved = savedFormOf(readDrafts(), waiting.draftKey, shown);
  if (!saved) return;
  const draft = withoutPictureBytes(saved, shown);
  try {
    if (localStorage.getItem(key) === null) return;
    keepPicturesWithoutBytes(shown.images, draft.attachments, true);
    // Typed back to what was sent, it is again the message that the server may have.
    const changed = waiting.changed || !showsMessage(waiting);
    localStorage.setItem(key, JSON.stringify({ ...waiting, draft, ...(changed && { changed }) }));
  } catch {
    // What was written down before stays.
  }
}

/**
 * Keeps a message written down until its field is empty: the one saved draft belongs to all tabs,
 * and the next save of another one takes it. Showing it is no edit of this tab, nor is a file of it
 * that is uploaded again: what another tab saved in its place stays until the person changes this.
 */
async function forgetOnceEmpty(waiting: WaitingMessage): Promise<void> {
  const { draftKey, messageId } = waiting;
  const emptied = makeSignal();
  let seen: unknown = null;
  let edited = false;
  const look = () => {
    const state = readDrafts();
    const shown = state.draftsByThreadKey[draftKey];
    if (shown === seen) return;
    seen = shown;
    if (shown === undefined || !composerDraftHasUserContent(shown)) return emptied.give();
    edited ||= !showsMessage(waiting);
    if (edited) return writeEdited(waiting, shown);
    const now = partializeComposerDraftStoreState(state).draftsByThreadKey[draftKey];
    changeSavedDrafts((saved) => ({
      ...saved,
      draftsByThreadKey: withEntry(saved.draftsByThreadKey, draftKey, now),
    }));
  };
  const stop = useComposerDraftStore.subscribe(look);
  look();
  await emptied.given;
  stop();
  forgetWaitingMessage(messageId);
}

/** Writes the message down again when it leaves, and only then lets go of its saved draft. */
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
      return command.run(registry, {
        ...target,
        input: {
          ...target.input,
          onSent: () => {
            const written = saveWaitingMessage(
              message.messageId,
              threadRef,
              registry.get(threadStateAtom(threadRef)),
            );
            // Storage that refuses it leaves the message to the saved draft until the answer.
            if (written) onSent();
          },
        },
      } as W);
    },
  };
}

/**
 * Keeps a text that starts one thread per model in storage until the server answers. `starting`
 * goes with each start and `done` with each model that is through, also one that was skipped.
 * `sent` ends once every start is written down. Storage that refuses that leaves the text to the
 * saved draft until `answered`.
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
  if (!waiting.changed && userMessageIds(thread).includes(waiting.messageId)) return "arrived";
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

/** Where the upload of a file went. The composer uploads a restored one again by itself. */
const UPLOADED_TO = new Set(["uploadedAttachmentId", "uploadEnvironmentId"]);

/**
 * What the person sees of a draft. Settings do not count, nor how its pictures and files are stored:
 * the bytes of a file can come back after its name, type and size.
 */
function contentOf(draft: unknown): string {
  return JSON.stringify(draft, (key, value: unknown) =>
    NOT_CONTENT.has(key) || UPLOADED_TO.has(key) || (key === "file" && isBytes(value))
      ? undefined
      : value,
  );
}

const isBytes = (value: unknown) => value === null || value instanceof File;

/** Finds the text that was just put back here, for as long as nothing about it was changed. */
function givenText(waiting: WaitingMessage, target: ComposerThreadTarget) {
  const given = contentOf(readDrafts().getComposerDraft(target));
  // A draft whose thread turns up after all moves its text to the thread's own field.
  return () =>
    [target, waiting.threadRef].find(
      (place) =>
        contentOf(readDrafts().getComposerDraft(place)) === given &&
        !hasPendingKeys(composerTargetKey(place)),
    );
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
  const findGiven = givenText(waiting, target);
  const over = makeSignal();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // While the server is away nothing can arrive, so the time starts with its first answer.
  void nextAnswer(waiting, threadStateAtom, () => true, over.given).then((answer) => {
    if (answer !== null) timer = setTimeout(over.give, LATE_ARRIVAL_MS);
  });
  const stop = useComposerDraftStore.subscribe(() => {
    if (findGiven() === undefined) over.give();
  });
  const arrived = await nextAnswer(
    waiting,
    threadStateAtom,
    (answer) => answer === "arrived",
    over.given,
  );
  over.give();
  clearTimeout(timer);
  stop();
  const place = arrived === null ? undefined : findGiven();
  if (place !== undefined) readDrafts().clearComposerContent(place);
}

const isDraft = ({ draftKey }: WaitingMessage) =>
  readDrafts().draftThreadsByThreadKey[draftKey] !== undefined;

/** Resolves with the next change of what the person sees in this field. */
function fieldChanged(target: ComposerThreadTarget): Promise<void> {
  const shown = () => contentOf(readDrafts().getComposerDraft(target));
  const before = shown();
  const changed = makeSignal();
  const stop = useComposerDraftStore.subscribe(() => {
    if (shown() !== before) changed.give();
  });
  return changed.given.finally(stop);
}

/**
 * Offers the text for copying until the person copied it, closed the notice, or it arrived, and at
 * most until `until`. A notice that cannot tell also ends with the first answer that can, and
 * returns it.
 */
async function offerCopy(
  waiting: WaitingMessage,
  threadStateAtom: ThreadStateAtom,
  answer: Answer,
  inField: boolean,
  until?: Promise<void>,
): Promise<Answer | null> {
  // A new thread that is not there was never made. Its draft is open, with something newer in it.
  const told = answer === "no-thread" && isDraft(waiting) ? "missing" : answer;
  const text = waiting.draft.prompt;
  const m = await getMessages();
  const names = [...waiting.draft.attachments, ...(waiting.draft.files ?? [])].map(
    ({ name }) => name,
  );
  // The copy has the text alone.
  const withoutFiles =
    names.length > 0 && !inField
      ? `${m(msg("Some attachments were not restored"))}: ${names.join(", ")}`
      : "";
  const closed = makeSignal();
  const toastId = toastManager.add({
    ...stackedThreadToast({
      type: "error",
      title:
        told === "missing" || told === "archived"
          ? m(msg("Message not sent"))
          : m(msg("Message may not have been sent")),
      description: [
        told === "no-thread"
          ? [m(msg("This thread is no longer available")), text.trim()].filter(Boolean).join(": ")
          : told === "missing" && !inField
            ? m(msg("Your new draft was kept. Copy the failed message to send it again."))
            : text,
        withoutFiles,
      ]
        .filter(Boolean)
        .join(" "),
      timeout: 0,
      data: { hideCopyButton: true },
      // What is in a field that people look at needs no copy.
      ...(text.trim().length > 0 && until === undefined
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
  void until?.then(() => toastManager.close(toastId));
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
  // It never left, and its field has it from the saved draft. Of several starts some may have left,
  // but none with a text that was changed since.
  if ((!waiting.starts || waiting.changed) && showsMessage(waiting)) {
    // Another tab may have saved over it since this one loaded it.
    return isSavedOver(waiting) ? forgetOnceEmpty(waiting) : leaveToField(messageId);
  }
  let answer = await nextAnswer(waiting, threadStateAtom, () => true);
  while (answer !== null && answer !== "arrived") {
    // A message of this page that fails now needs the field, and would be in its notice alone.
    await ownSends.get(waiting.draftKey);
    const target =
      answer === "missing" || answer === "archived" || (answer === "no-thread" && isDraft(waiting))
        ? putBack(waiting)
        : null;
    if (target !== null) {
      const findGiven = givenText(waiting, target);
      void takeBackOnArrival(waiting, threadStateAtom, target);
      // Its field keeps it from here on. A reload while the notice stands must not put it back again.
      leaveToField(messageId);
      // Seen in its field only by who looks there. That notice needs no lock, so nobody waits for it.
      const until = answer === "archived" ? undefined : fieldChanged(target);
      const told = offerCopy(waiting, threadStateAtom, answer, true, until).then((later) => {
        // The notice can hear of it later than the text is taken back, and its end says that it is there.
        const place = later === "arrived" ? findGiven() : undefined;
        if (place !== undefined) readDrafts().clearComposerContent(place);
        return later;
      });
      if (until !== undefined) return;
      answer = await told;
    } else answer = await offerCopy(waiting, threadStateAtom, answer, false);
  }
  forgetWaitingMessage(messageId);
}

/**
 * Whether another tab saved a text of its own over a message that is back in its field. This tab
 * takes the field for unchanged, so where nothing is stored any more, its next save has to write it.
 */
function isSavedOver({ draftKey }: WaitingMessage): boolean {
  let savedOver = false;
  try {
    changeSavedDrafts((saved) => {
      const { [draftKey]: before, ...others } = saved.draftsByThreadKey;
      const stored = readStoredComposerDraftState()?.draftsByThreadKey[draftKey];
      if (!stored || !persistedComposerDraftHasUserContent(stored)) {
        return { ...saved, draftsByThreadKey: others };
      }
      savedOver = sentContentOf(stored) !== sentContentOf(before);
      return saved;
    });
  } catch {
    // What cannot be read may be there.
    return true;
  }
  return savedOver;
}

/** Whether the message's field shows what was sent. A failed send puts its text back trimmed. */
function showsMessage({ draft, draftKey }: WaitingMessage): boolean {
  const state = readDrafts();
  const shown = state.draftsByThreadKey[draftKey];
  if (shown === undefined || !composerDraftHasUserContent(shown)) return false;
  const saved = savedFormOf(state, draftKey, shown);
  const trimmed = (form: typeof draft) =>
    sentContentOf({ ...form, prompt: trimMessageText(form.prompt) });
  return saved !== undefined && trimmed(saved) === trimmed(draft);
}

/**
 * Takes a field that follows another tab for saved. That is no edit of this tab: its next save must
 * not take away what the other tab has typed or put back there since.
 */
function takeFieldForSaved(key: string): void {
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
 * Another tab shows a message again that it could not send, and the next text typed in an empty
 * field here would be saved over it. So it is shown here too, unless the thread has it by now.
 */
function showAgain(waiting: WaitingMessage, threadStateAtom: ThreadStateAtom, reloadMs: number) {
  const { draftKey, messageId, threadRef } = waiting;
  // A new thread's draft that this tab does not know has no field here.
  if (!isDraft(waiting) && draftKey !== composerTargetKey(threadRef)) return;
  if (showsMessage(waiting)) return void shownAgain.add(messageId);
  if (answerOf(appAtomRegistry.get(threadStateAtom(threadRef)), waiting) === "arrived") return;
  const target = ownSends.has(draftKey) ? null : putBack(waiting);
  if (target !== null) {
    shownAgain.add(messageId);
    takeFieldForSaved(draftKey);
    void takeBackOnArrival(waiting, threadStateAtom, target);
    return;
  }
  // Something newer stands here, or was just sent and may come back, and will be saved over it. The
  // tabs that show the message see this and hold it while they do. After them it is given back here.
  try {
    localStorage.setItem(KEY_PREFIX + messageId, JSON.stringify(waiting));
  } catch {
    return;
  }
  void giveBackOnceClosed(messageId, threadStateAtom, reloadMs);
}

/**
 * A second tab that shows the same unsent text would send it again. When another tab sends exactly
 * what stands in a field here, the field is emptied. Should that tab close before the answer, the
 * message is given back here, as on page start, also when no field here showed it, and at once when
 * that tab could not send it. Without locks nobody can tell, so the text stays.
 */
function followOtherTabs(threadStateAtom: ThreadStateAtom, reloadMs: number): void {
  window.addEventListener("storage", ({ key, newValue, oldValue }) => {
    if (!key?.startsWith(KEY_PREFIX) || newValue === null || !navigator.locks) return;
    if (newValue === BACK) {
      if (oldValue !== null) showAgain(JSON.parse(oldValue), threadStateAtom, reloadMs);
      return;
    }
    // It is written again when it leaves. By then the same words may be typed here anew.
    if (oldValue !== null) return;
    // Not what stands there now: a quick answer has taken it away again.
    const waiting = JSON.parse(newValue) as WaitingMessage;
    const { draftKey, messageId, threadRef } = waiting;
    if (shownAgain.has(messageId)) {
      void holdMessage(messageId, () => forgetOnceEmpty(waiting));
      return;
    }
    const target = isDraft(waiting) ? DraftId.make(draftKey) : threadRef;
    if (!hasPendingKeys(composerTargetKey(target)) && showsMessage(waiting)) {
      readDrafts().clearComposerContent(target);
      takeFieldForSaved(draftKey);
      // A new thread's draft that this tab does not know has no field here.
    } else if (!isDraft(waiting) && draftKey !== composerTargetKey(threadRef)) return;
    void giveBackOnceClosed(messageId, threadStateAtom, reloadMs);
  });
}

/** On page start: a message the closed page sent, and that its thread lacks, goes back to its field. */
export function restoreWaitingMessages(
  threadStateAtom: ThreadStateAtom,
  reloadMs = RELOAD_MS,
): void {
  restoreTypedHere();
  followOtherTabs(threadStateAtom, reloadMs);
  // What was on its way ended with the page before.
  ownSends.clear();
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
