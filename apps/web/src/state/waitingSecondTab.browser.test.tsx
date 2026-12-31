import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { EventId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { toastManager } from "~/components/ui/toast";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  type ComposerThreadTarget,
  DraftId,
  useComposerDraftStore,
} from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  pushThreadEvent,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { emptyDataUrl, keepPicture } from "~/lib/keptPictures";
import { environmentThreadDetails } from "./threads";
import { restoreWaitingMessages } from "./waitingMessages";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const editor = page.getByTestId("composer-editor");
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const refOf = ({ id }: FakeThread) => scopeThreadRef(ENVIRONMENT_ID, id);
const draftOf = (thread: FakeThread) =>
  useComposerDraftStore.getState().getComposerDraft(refOf(thread));
const picturesOf = (thread: FakeThread) => draftOf(thread)?.images.map(({ name }) => name) ?? [];
const waitingKeys = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("t3code:waiting-message:"));
const saveNow = () => window.dispatchEvent(new Event("beforeunload"));
const savedDrafts = () => localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!;
// The send of a tab that is closed here goes on in this page, and 60 seconds later its notice would
// stand in the test that runs then. Its clock stops, as it does with a tab that is really closed.
const MESSAGE_DISPATCH_TIMEOUT_MS = 60_000;
/** Ends the two minutes in which a text that was put back is taken out again. */
const afterTwoMinutes: Array<() => void> = [];
const { setTimeout: startTimer } = window;
vi.spyOn(window, "setTimeout").mockImplementation(((
  handler: TimerHandler,
  delay?: number,
  ...args: unknown[]
) =>
  delay === MESSAGE_DISPATCH_TIMEOUT_MS
    ? 0
    : delay === 2 * MESSAGE_DISPATCH_TIMEOUT_MS
      ? afterTwoMinutes.push(handler as () => void)
      : startTimer(handler, delay, ...args)) as typeof startTimer);

/** What the app waits in place of ten seconds. */
const RELOAD_MS = 1_000;
/** The line hangs: the server gets the message and nobody hears of it. */
const hangingLine = {
  acceptCommands: true,
  holdCommand: ({ type }: { readonly type: string }) => type === "message.dispatch",
};

async function type(text: string) {
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  await expect.element(editor).toHaveTextContent(text);
}

async function pastePicture(thread: FakeThread) {
  const clipboardData = new DataTransfer();
  const bytes = Uint8Array.from(atob(PNG), (char) => char.charCodeAt(0));
  clipboardData.items.add(new File([bytes], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(picturesOf(thread)).toEqual(["shot.png"]));
}

/**
 * Sends for real, and gives what the page stored for the sent message, and its drafts after that.
 * Then this page is a second one, which loaded the draft before it was sent.
 */
async function sentElsewhere(
  {
    path,
    target,
    ready,
    expectSent,
  }: { path: string; target: ComposerThreadTarget; ready: string; expectSent: () => void },
  text: string,
  attach?: () => Promise<void>,
) {
  using _uploads = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  using _status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  const draft = () => useComposerDraftStore.getState().getComposerDraft(target);
  let unsent: ReadonlyArray<[string, string]>;
  let key: string;
  let entry: string;
  {
    await using _app = await openApp(path);
    await expect.element(page.getByText(ready, { exact: true }).first()).toBeVisible();
    await attach?.();
    await type(text);
    await vi.waitFor(() =>
      expect(draft()?.persistedAttachments).toHaveLength(draft()?.images.length ?? 0),
    );
    saveNow();
    unsent = Object.entries({ ...localStorage });
    // The other tab below holds the lock of the sending one, not this page.
    using _locks = vi
      .spyOn(Navigator.prototype, "locks", "get")
      .mockReturnValue(undefined as never);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(expectSent);
    expect(waitingKeys()).toHaveLength(1);
    key = waitingKeys()[0]!;
    entry = localStorage.getItem(key)!;
  }
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().sendingDraftsByThreadKey).toEqual({}),
  );
  saveNow();
  const drafts = savedDrafts();
  await becomeSecondTab(unsent);
  expect(draft()?.prompt).toContain(text);
  return { key, entry, drafts };
}

/** From here on this page is one that loaded what was stored before the message was sent. */
async function becomeSecondTab(unsent: ReadonlyArray<[string, string]>) {
  localStorage.clear();
  for (const [name, value] of unsent) localStorage.setItem(name, value);
  await useComposerDraftStore.persist.rehydrate();
  useComposerDraftStore.setState((state) => ({ ...state }));
  saveNow();
  startPage();
}

/** A test starts with nothing stored, no notice and no tab of the test before, and one page. */
function newBrowser(...environment: Parameters<typeof installFakeEnvironment>) {
  for (const frame of otherTabs) frame.remove();
  otherTabs.clear();
  localStorage.clear();
  useComposerDraftStore.setState({
    ...useComposerDraftStore.getInitialState(),
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    sendingDraftsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
  startPage();
  return installFakeEnvironment(...environment);
}

let closePage = () => {};
/** What the app does once when it starts. The page before it is closed and hears nothing any more. */
function startPage(threadStateAtom = environmentThreadDetails.stateAtom) {
  closePage();
  toastManager.close();
  using listen = vi.spyOn(window, "addEventListener");
  restoreWaitingMessages(threadStateAtom, RELOAD_MS);
  const [, heard] = listen.mock.calls.find(([name]) => name === "storage")!;
  closePage = () => window.removeEventListener("storage", heard);
}

const inThread = (thread: FakeThread) => ({
  path: `/${ENVIRONMENT_ID}/${thread.id}`,
  target: refOf(thread),
  ready: `Answer 0 for ${thread.id}.`,
  expectSent: () =>
    expect(dispatchedCommands().filter(({ type }) => type === "message.dispatch")).toHaveLength(1),
});

/** The drafts that are saved now, with another text in the field of this thread. */
function draftsWith(thread: FakeThread, prompt: string): string {
  const drafts = JSON.parse(savedDrafts());
  const key = scopedThreadKey(refOf(thread));
  drafts.state.draftsByThreadKey[key] = {
    ...drafts.state.draftsByThreadKey[key],
    prompt,
    attachments: [],
  };
  return JSON.stringify(drafts);
}

const otherTabs = new Set<HTMLIFrameElement>();
/** A frame of the same origin: its writes reach this page as the browser's own storage events. */
async function openOtherTab(key: string) {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  otherTabs.add(frame);
  const { localStorage: storage, navigator: other } = frame.contentWindow!;
  await new Promise<void>((held) => {
    void other.locks.request(key, () => {
      held();
      return new Promise(() => {});
    });
  });
  /** What this tab hears of messages, in order. */
  const heard: Array<[string | null, string | null]> = [];
  frame.contentWindow!.addEventListener("storage", ({ key: name, newValue, oldValue }) => {
    if (name?.startsWith("t3code:waiting-message:")) heard.push([oldValue, newValue]);
  });
  return { storage, heard, close: () => frame.remove() };
}

/**
 * Sends for real while the upload fails, and gives what the other tabs hear of it, step by step.
 * Then this page is the second tab, and `begin` and `fail` do the same steps from the first one.
 */
async function failedElsewhere(
  thread: FakeThread,
  text: string,
  whileOpen?: (other: Awaited<ReturnType<typeof openOtherTab>>, key: string) => Promise<void>,
) {
  let fail!: () => void;
  const failed = new Promise<void>((resolve) => {
    fail = resolve;
  });
  const uploads = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.flatMap(
      Effect.promise(() => failed),
      () => Effect.die("No upload."),
    ),
  );
  const listener = await openOtherTab("nobody holds this");
  let unsent: ReadonlyArray<[string, string]>;
  let sentKey: string;
  {
    await using _app = await openApp(inThread(thread).path);
    await expect.element(page.getByText(inThread(thread).ready).first()).toBeVisible();
    await pastePicture(thread);
    await type(text);
    await vi.waitFor(() => expect(draftOf(thread)?.persistedAttachments).toHaveLength(1));
    saveNow();
    unsent = Object.entries({ ...localStorage });
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(listener.heard).toHaveLength(1));
    sentKey = waitingKeys()[0]!;
    fail();
    await vi.waitFor(() => expect(draftOf(thread)?.prompt).toContain(text));
    await vi.waitFor(() => expect(listener.heard.at(-1)?.[1]).toBeNull());
    await whileOpen?.(listener, sentKey);
  }
  listener.close();
  // This page remembers its own messages, so the one of the first tab gets another name.
  const messageId = `${sentKey.split(":").at(-1)!}-there`;
  const renamed = (value: string) => value.replaceAll(sentKey.split(":").at(-1)!, messageId);
  const [first, ...rest] = listener.heard.map(([, value]) => value && renamed(value));
  const key = renamed(sentKey);
  await becomeSecondTab(unsent);
  return {
    key,
    messageId,
    entry: first!,
    fail: (storage: Storage) => {
      for (const value of rest) {
        if (value === null) storage.removeItem(key);
        else storage.setItem(key, value);
      }
    },
    [Symbol.dispose]: () => uploads[Symbol.dispose](),
  };
}

/** Here again at once: the first tab is still open, and nobody waits for a server. */
const expectShownAgain = (thread: FakeThread, text: string) =>
  vi.waitFor(() => expect(draftOf(thread)?.prompt ?? "").toContain(text), { timeout: 4_000 });

/** Resolves once this page has heard that the message's entry is gone. */
const heardThatItWent = (key: string) =>
  new Promise<void>((resolve) => {
    const look = (event: StorageEvent) => {
      if (event.key !== key || event.newValue !== null) return;
      window.removeEventListener("storage", look);
      resolve();
    };
    window.addEventListener("storage", look);
  });

/** What the other tabs hear when a message is back in a field, which an answered one never says. */
const shownAgain = (entry: string) => [
  [entry, JSON.stringify({ back: true })],
  [JSON.stringify({ back: true }), null],
];

/** The notice comes, and no save of this tab until then takes the other text away. */
async function expectNoticeAndSaved(newer: string) {
  const notice = page.getByText("Message not sent");
  await vi.waitFor(
    () => {
      saveNow();
      expect(savedDrafts()).toContain(newer);
      expect(notice.query()).not.toBeNull();
    },
    { timeout: 8_000 },
  );
}

it("empties the field when another tab sends what stands there, and gives it back if that tab closes", async () => {
  const [thread, elsewhere] = [threadWithHistory("tab-same", 1), threadWithHistory("tab-else", 1)];
  using _environment = newBrowser([thread, elsewhere], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "sent in the first tab", () =>
    pastePicture(thread),
  );
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("sent in the first tab");
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(key, entry);
  await expect.element(editor).toHaveTextContent("");
  expect(picturesOf(thread)).toEqual([]);
  // This tab still saves what is typed in it.
  useComposerDraftStore.getState().setPrompt(refOf(elsewhere), "typed here since");
  saveNow();
  expect(savedDrafts()).toContain("typed here since");
  expect(waitingKeys()).toEqual([key]);

  const thirdTab = await openOtherTab("nobody holds this");
  const savedBefore: string[] = [];
  const { setItem } = Storage.prototype;
  using _storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    name,
    value,
  ) {
    if (name === key) savedBefore.push(savedDrafts());
    setItem.call(this, name, value);
  });
  otherTab.close();
  await expect.element(editor).toHaveTextContent("sent in the first tab");
  expect(picturesOf(thread)).toEqual(["shot.png"]);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  expect(savedBefore).toEqual([expect.stringContaining("sent in the first tab")]);
  // It was emptied as well.
  await vi.waitFor(() => expect(thirdTab.heard).toEqual(shownAgain(entry)));
  thirdTab.close();
});

it("gives a message back that it never showed, and says so, once the other tab is closed", async () => {
  const thread = threadWithHistory("tab-unseen", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "typed over there");
  useComposerDraftStore.getState().clearComposerContent(refOf(thread));
  saveNow();
  await using _app = await openApp(inThread(thread).path);
  await expect.element(page.getByText(inThread(thread).ready).first()).toBeVisible();
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(key, entry);
  await vi.waitFor(async () =>
    expect((await navigator.locks.query()).pending?.map(({ name }) => name)).toContain(key),
  );
  expect(draftOf(thread)?.prompt ?? "").toBe("");

  otherTab.close();
  await expect.element(editor).toHaveTextContent("typed over there");
  await expect
    .element(page.getByRole("dialog", { name: "Message not sent" }))
    .toHaveTextContent("Message not senttyped over there");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it.each([
  ["as it was sent", false],
  ["as it was changed there since", true],
])("offers a message %s once the tab that kept it is closed", async (_how, changedThere) => {
  const thread = threadWithHistory(`tab-kept-${changedThere}`, 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "failed over there");
  useComposerDraftStore.getState().setPrompt(refOf(thread), "typed here since");
  saveNow();
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("typed here since");
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(key, entry);
  if (changedThere) {
    const waiting = JSON.parse(entry);
    waiting.draft.prompt += " and more";
    otherTab.storage.setItem(key, JSON.stringify({ ...waiting, changed: true }));
  }

  otherTab.close();
  await expectNoticeAndSaved("typed here since");
  expect(draftOf(thread)?.prompt).toBe("typed here since");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith(`failed over there${changedThere ? " and more" : ""}`);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("shows a message again as soon as the other tab could not send it, and never loses it", async () => {
  const thread = threadWithHistory("tab-failed", 1);
  using _environment = newBrowser([thread], hangingLine);
  using there = await failedElsewhere(thread, "not sent over there");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("not sent over there");
  const otherTab = await openOtherTab(there.key);
  otherTab.storage.setItem(there.key, there.entry);
  await expect.element(editor).toHaveTextContent("");

  there.fail(otherTab.storage);
  await expectShownAgain(thread, "not sent over there");
  await expect.element(editor).toHaveTextContent("not sent over there");
  expect(picturesOf(thread)).toEqual(["shot.png"]);
  // That was no edit here, so what the other tab goes on typing stays saved.
  const before = savedDrafts();
  otherTab.storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, draftsWith(thread, "goes on over there"));
  await vi.waitFor(() => expect(savedDrafts()).toContain("goes on over there"));
  saveNow();
  expect(savedDrafts()).toContain("goes on over there");
  otherTab.storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, before);
  await vi.waitFor(() => expect(savedDrafts()).toBe(before));

  // What destroyed it: the next letters typed here, and then the other tab is reloaded or closed.
  otherTab.close();
  await userEvent.click(editor);
  await userEvent.keyboard("{End}");
  await cdp().send("Input.insertText", { text: " and another thought" });
  await vi.waitFor(() => expect(draftOf(thread)?.prompt).toContain("another thought"));
  saveNow();
  for (const part of ["not sent over there", "another thought", "shot.png"]) {
    expect(savedDrafts()).toContain(part);
  }
  expect(dispatchedCommands().filter(({ type }) => type === "message.dispatch")).toEqual([]);
});

it("brings back a picture too large for the saved draft with the message", async () => {
  const thread = threadWithHistory("tab-failed-large", 1);
  using _environment = newBrowser([thread], hangingLine);
  using there = await failedElsewhere(thread, "look at the large one");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("look at the large one");
  const [image] = draftOf(thread)!.images;
  expect(await keepPicture(image!)).toBe(true);
  const otherTab = await openOtherTab(there.key);
  const waiting = JSON.parse(there.entry);
  waiting.draft.attachments[0].dataUrl = emptyDataUrl("image/png");
  otherTab.storage.setItem(there.key, JSON.stringify(waiting));
  await expect.element(editor).toHaveTextContent("");
  there.fail(otherTab.storage);
  await expectShownAgain(thread, "look at the large one");
  await vi.waitFor(() => expect(draftOf(thread)!.images[0]?.file.size).toBe(image!.sizeBytes));
  otherTab.close();
});

it("stays empty when the message was answered, though the saved draft still has it", async () => {
  const thread = threadWithHistory("tab-answered", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "answered at once");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("answered at once");
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(key, entry);
  await expect.element(editor).toHaveTextContent("");
  expect(savedDrafts()).toContain("answered at once");

  const went = heardThatItWent(key);
  otherTab.storage.setItem(key, JSON.stringify({ ...JSON.parse(entry), sentAt: 1 }));
  otherTab.storage.removeItem(key);
  await went;
  expect(draftOf(thread)?.prompt ?? "").toBe("");
  otherTab.close();
});

it("stays empty when the thread has the message and only its answer was lost", async () => {
  const thread = threadWithHistory("tab-arrived", 1);
  using _environment = newBrowser([thread], hangingLine);
  using there = await failedElsewhere(thread, "there after all");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("there after all");
  const otherTab = await openOtherTab(there.key);
  otherTab.storage.setItem(there.key, there.entry);
  await expect.element(editor).toHaveTextContent("");
  const item = thread.items[0]!;
  pushThreadEvent({
    id: EventId.make("event-there"),
    type: "turn-item.updated",
    threadId: thread.id,
    occurredAt: item.updatedAt,
    payload: {
      ...item,
      id: TurnItemId.make("item-there"),
      messageId: there.messageId,
      text: "the server has it",
      ordinal: 9,
    },
  } as never);
  await expect.element(page.getByText("the server has it")).toBeVisible();

  const went = heardThatItWent(there.key);
  there.fail(otherTab.storage);
  await went;
  expect(draftOf(thread)?.prompt ?? "").toBe("");
  expect(waitingKeys()).toEqual([]);
  otherTab.close();
});

it("keeps what was typed here meanwhile, and the failed message too", async () => {
  const thread = threadWithHistory("tab-failed-typed", 1);
  using _environment = newBrowser([thread], hangingLine);
  using there = await failedElsewhere(thread, "not sent over there");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("not sent over there");
  const otherTab = await openOtherTab(there.key);
  otherTab.storage.setItem(there.key, there.entry);
  await expect.element(editor).toHaveTextContent("");

  // Somebody who goes on typing has saved nothing yet when it fails.
  useComposerDraftStore.getState().setPrompt(refOf(thread), "begun here since");
  const went = heardThatItWent(there.key);
  there.fail(otherTab.storage);
  await went;
  expect(draftOf(thread)?.prompt).toBe("begun here since");
  expect(localStorage.getItem(there.key)).toBe(there.entry);

  otherTab.close();
  await expectNoticeAndSaved("begun here since");
  expect(draftOf(thread)?.prompt).toBe("begun here since");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("not sent over there");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it.each([
  ["fails", "own-send-back"],
  ["is closed", "own-send-closed"],
])("keeps a message of its own that is refused after the one of a tab that %s", async (end, id) => {
  const thread = threadWithHistory(id, 1);
  using _environment = newBrowser([thread], hangingLine);
  using there = await failedElsewhere(thread, "not sent over there");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("not sent over there");
  const otherTab = await openOtherTab(there.key);
  otherTab.storage.setItem(there.key, there.entry);
  await expect.element(editor).toHaveTextContent("");
  await type("sent from here");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(inThread(thread).expectSent);
  await expect.element(editor).toHaveTextContent("");

  if (end === "fails") {
    const went = heardThatItWent(there.key);
    there.fail(otherTab.storage);
    await went;
  } else {
    otherTab.close();
    // The tab is not coming back: this one takes its message, and then keeps it for as long as its
    // own is on its way.
    let held = 0;
    await vi.waitFor(
      async () => {
        const { held: locks } = await navigator.locks.query();
        held = locks?.some(({ name }) => name === there.key) ? held + 1 : 0;
        expect(held > 3 || localStorage.getItem(there.key) === null).toBe(true);
      },
      { timeout: 8_000 },
    );
  }
  expect(draftOf(thread)?.prompt ?? "").toBe("");
  expect(localStorage.getItem(there.key)).toBe(there.entry);

  await rejectPendingCommand("The message was refused.");
  await expectShownAgain(thread, "sent from here");
  saveNow();
  // What a reload finds.
  const stored = JSON.stringify({ ...localStorage });
  expect(stored).toContain("sent from here");
  expect(stored).toContain("not sent over there");
  otherTab.close();
  await vi.waitFor(() => expect(page.getByText("Message not sent").query()).not.toBeNull(), {
    timeout: 8_000,
  });
  expect(draftOf(thread)?.prompt).toBe("sent from here");
  for (const key of waitingKeys()) localStorage.removeItem(key);
});

it("goes on showing a message that a third tab writes down again, and holds it after the first", async () => {
  const thread = threadWithHistory("tab-third", 1);
  using _environment = newBrowser([thread], hangingLine);
  using there = await failedElsewhere(thread, "not sent over there");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("not sent over there");
  const firstTab = await openOtherTab(there.key);
  firstTab.storage.setItem(there.key, there.entry);
  await expect.element(editor).toHaveTextContent("");
  there.fail(firstTab.storage);
  await expectShownAgain(thread, "not sent over there");

  const thirdTab = await openOtherTab("nobody holds this");
  const heard = new Promise((resolve) =>
    window.addEventListener("storage", resolve, { once: true }),
  );
  thirdTab.storage.setItem(there.key, there.entry);
  await heard;
  expect(draftOf(thread)?.prompt).toBe("not sent over there");

  firstTab.close();
  const holds = async () =>
    (await navigator.locks.query()).held?.some(({ name }) => name === there.key) ?? false;
  await vi.waitFor(async () => expect(await holds()).toBe(true));
  expect(localStorage.getItem(there.key)).toBe(there.entry);
  useComposerDraftStore.getState().clearComposerContent(refOf(thread));
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  thirdTab.close();
});

it("takes a message out again that the server turns out to have after a long time away", async () => {
  const thread = threadWithHistory("tab-away", 1);
  using _environment = newBrowser([thread], hangingLine);
  using there = await failedElsewhere(thread, "there after all");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("there after all");
  const live = appAtomRegistry.get(environmentThreadDetails.stateAtom(refOf(thread)));
  const away = Atom.make<typeof live>({ ...live, status: "synchronizing" });
  startPage(() => away);
  const otherTab = await openOtherTab(there.key);
  otherTab.storage.setItem(there.key, there.entry);
  await expect.element(editor).toHaveTextContent("");

  afterTwoMinutes.length = 0;
  there.fail(otherTab.storage);
  await expectShownAgain(thread, "there after all");
  for (const passed of afterTwoMinutes) passed();
  await expect.element(editor).toHaveTextContent("there after all");
  appAtomRegistry.set(away, {
    ...live,
    data: Option.map(live.data, (data) => ({
      ...data,
      messages: [
        ...data.messages,
        { ...data.messages[0]!, id: there.messageId as never, role: "user" as const },
      ],
    })),
  });
  await vi.waitFor(() => expect(draftOf(thread)?.prompt ?? "").toBe(""), { timeout: 4_000 });
  otherTab.close();
  startPage();
});

it("holds its own failed message while another tab has something newer, until its field is empty", async () => {
  const thread = threadWithHistory("tab-failed-here", 1);
  using _environment = newBrowser([thread], hangingLine);
  using _there = await failedElsewhere(thread, "not sent here", async (otherTab, key) => {
    const [, entry] = otherTab.heard[0]!;
    otherTab.storage.setItem(key, entry!);
    const holds = async () =>
      (await navigator.locks.query()).held?.some(({ name }) => name === key) ?? false;
    await vi.waitFor(async () => expect(await holds()).toBe(true));
    // It is no message of another tab, so the field stays.
    expect(draftOf(thread)?.prompt).toContain("not sent here");
    expect(waitingKeys()).toEqual([key]);

    useComposerDraftStore.getState().setPrompt(refOf(thread), "not sent here, changed");
    expect(localStorage.getItem(key)).toContain("not sent here, changed");
    expect(await holds()).toBe(true);
    useComposerDraftStore.getState().clearComposerContent(refOf(thread));
    await vi.waitFor(async () => expect(await holds()).toBe(false));
    expect(waitingKeys()).toEqual([]);
  });
});

it("tells the other tabs when a reload finds the message in its field, as it never left", async () => {
  const thread = threadWithHistory("tab-never-left", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "never left");
  const otherTab = await openOtherTab("nobody holds this");
  localStorage.setItem(key, entry);
  startPage();
  await vi.waitFor(() => expect(otherTab.heard.slice(1)).toEqual(shownAgain(entry)));
  expect(draftOf(thread)?.prompt).toContain("never left");
  otherTab.close();
});

it("empties the field once for a message, not again when it leaves the other tab", async () => {
  const thread = threadWithHistory("tab-again", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "yes");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("yes");
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(key, entry);
  await expect.element(editor).toHaveTextContent("");

  await type("yes");
  const heard = new Promise<StorageEvent>((resolve) =>
    window.addEventListener("storage", resolve, { once: true }),
  );
  const leaves = JSON.stringify({ ...JSON.parse(entry), sentAt: Number.MAX_SAFE_INTEGER });
  otherTab.storage.setItem(key, leaves);
  expect(await heard).toMatchObject({ key, oldValue: entry, newValue: leaves });
  expect(draftOf(thread)?.prompt).toBe("yes");
  otherTab.storage.removeItem(key);
  otherTab.close();
});

it("leaves the message to the tab that sent it, however often that is reloaded", async () => {
  const thread = threadWithHistory("tab-reload", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "goes on over there");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("goes on over there");
  let otherTab = await openOtherTab(key);
  otherTab.storage.setItem(key, entry);
  await expect.element(editor).toHaveTextContent("");

  const waitsAgain = async () =>
    expect((await navigator.locks.query()).pending?.map(({ name }) => name)).toContain(key);
  for (const reload of ["first", "second"]) {
    otherTab.close();
    otherTab = await openOtherTab(key);
    expect(otherTab.storage.getItem(key), `after the ${reload} reload`).toBe(entry);
    await vi.waitFor(waitsAgain, { timeout: 4_000 });
    expect(draftOf(thread)?.prompt ?? "").toBe("");
  }
  otherTab.close();
  await expect.element(editor).toHaveTextContent("goes on over there");
});

it("offers the message for copying when the other tab has saved a newer text", async () => {
  const thread = threadWithHistory("tab-newer", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "sent over there");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("sent over there");
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, draftsWith(thread, "typed there since"));
  otherTab.storage.setItem(key, entry);
  await expect.element(editor).toHaveTextContent("");
  saveNow();
  expect(savedDrafts()).toContain("typed there since");

  otherTab.close();
  await expectNoticeAndSaved("typed there since");
  expect(draftOf(thread)?.prompt ?? "").toBe("");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("sent over there");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("gives one notice for a message that it finds at its start and hears of as well", async () => {
  const thread = threadWithHistory("tab-one-notice", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "sent over there");
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("sent over there");
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, draftsWith(thread, "typed there since"));
  // The browser tells of the write only after this page has started and read it.
  otherTab.storage.setItem(key, entry);
  startPage();
  await expect.element(editor).toHaveTextContent("");
  otherTab.close();
  await expectNoticeAndSaved("typed there since");
  const { held, pending } = await navigator.locks.query();
  expect(held?.map(({ name }) => name)).toContain(key);
  expect(pending?.map(({ name }) => name)).toContain(key);
  expect(page.getByText("Message not sent").elements()).toHaveLength(1);

  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("sent over there");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  // The second wait has its turn now, and finds nothing left to give.
  using read = vi.spyOn(Storage.prototype, "getItem");
  await vi.waitFor(() => expect(read).toHaveBeenCalledWith(key), { timeout: 4_000 });
  await vi.waitFor(() => expect(page.getByText("Message not sent").query()).toBeNull());
});

it("finds a newer text under the key of the thread that a draft has become", async () => {
  const thread = threadWithHistory("tab-grown", 1);
  using _environment = newBrowser([thread], hangingLine);
  const draftId = DraftId.make("draft-grown");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: thread.id,
  });
  store.setPrompt(draftId, "began the thread");
  saveNow();
  const { [draftId]: draft } = JSON.parse(savedDrafts()).state.draftsByThreadKey;
  store.clearComposerContent(draftId);
  saveNow();
  localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, draftsWith(thread, "typed there since"));
  const waiting = {
    messageId: "message-grown",
    threadRef: refOf(thread),
    draftKey: draftId,
    lastOrdinal: null,
    sentAt: Number.MAX_SAFE_INTEGER,
    draft,
  };
  localStorage.setItem(`t3code:waiting-message:v1:${waiting.messageId}`, JSON.stringify(waiting));
  startPage();
  await using _app = await openApp(inThread(thread).path);
  await expectNoticeAndSaved("typed there since");
  using _copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("saves a new thread's draft as unsent when it is given back", async () => {
  using _environment = newBrowser([]);
  const draftId = DraftId.make("draft-tab");
  const threadId = ThreadId.make("thread-tab-new");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });
  const launch = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  using _unknown = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.fail(new Error("No such thread.")),
  );
  const environmentFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) =>
    (input instanceof Request ? input.url : String(input)).includes(`/threads/${threadId}/`)
      ? Response.json(
          {
            _tag: "EnvironmentResourceNotFoundError",
            code: "not_found",
            reason: "thread_not_found",
            traceId: "trace",
          },
          { status: 404 },
        )
      : environmentFetch(input, init);
  const path = `/draft/${draftId}`;
  const { key, entry, drafts } = await sentElsewhere(
    {
      path,
      target: draftId,
      ready: "render",
      expectSent: () => expect(launch).toHaveBeenCalledOnce(),
    },
    "begins a thread",
  );
  const startedIn = (saved: string) =>
    JSON.parse(saved).state.draftThreadsByThreadKey[draftId]?.promotedTo ?? null;
  expect(startedIn(savedDrafts())).toBeNull();
  expect(startedIn(drafts)).toMatchObject({ threadId });

  await using _app = await openApp(path);
  await expect.element(editor).toHaveTextContent("begins a thread");
  const otherTab = await openOtherTab(key);
  otherTab.storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, drafts);
  otherTab.storage.setItem(key, entry);
  await expect.element(editor).toHaveTextContent("");
  saveNow();
  // While the other tab still sends it, it stays started.
  expect(startedIn(savedDrafts())).toMatchObject({ threadId });

  otherTab.close();
  await expect.element(editor).toHaveTextContent("begins a thread");
  saveNow();
  expect(savedDrafts()).toContain("begins a thread");
  expect(startedIn(savedDrafts())).toBeNull();
});

it("leaves a field alone that holds more than another tab sent", async () => {
  const thread = threadWithHistory("tab-more", 1);
  using _environment = newBrowser([thread], hangingLine);
  const { key, entry } = await sentElsewhere(inThread(thread), "begun together", () =>
    pastePicture(thread),
  );
  await using _app = await openApp(inThread(thread).path);
  await expect.element(editor).toHaveTextContent("begun together");
  useComposerDraftStore.getState().setPrompt(refOf(thread), "begun together, and more here");
  const otherTab = await openOtherTab(key);
  const heard = new Promise((resolve) =>
    window.addEventListener("storage", resolve, { once: true }),
  );
  otherTab.storage.setItem(key, entry);
  await heard;
  expect(draftOf(thread)?.prompt).toBe("begun together, and more here");
  expect(picturesOf(thread)).toEqual(["shot.png"]);
  otherTab.storage.removeItem(key);
  otherTab.close();
});
