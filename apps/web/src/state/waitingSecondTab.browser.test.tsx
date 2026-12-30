import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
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
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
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
  localStorage.clear();
  for (const [name, value] of unsent) localStorage.setItem(name, value);
  await useComposerDraftStore.persist.rehydrate();
  useComposerDraftStore.setState((state) => ({ ...state }));
  saveNow();
  expect(draft()?.prompt).toContain(text);
  // What the app does once when it starts.
  restoreWaitingMessages(environmentThreadDetails.stateAtom, RELOAD_MS);
  return { key, entry, drafts };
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

/** A frame of the same origin: its writes reach this page as the browser's own storage events. */
async function openOtherTab(key: string) {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const { localStorage: storage, navigator: other } = frame.contentWindow!;
  await new Promise<void>((held) => {
    void other.locks.request(key, () => {
      held();
      return new Promise(() => {});
    });
  });
  return { storage, close: () => frame.remove() };
}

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
  using _environment = installFakeEnvironment([thread, elsewhere], hangingLine);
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

  otherTab.close();
  await expect.element(editor).toHaveTextContent("sent in the first tab");
  expect(picturesOf(thread)).toEqual(["shot.png"]);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("empties the field once for a message, not again when it leaves the other tab", async () => {
  const thread = threadWithHistory("tab-again", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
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
  using _environment = installFakeEnvironment([thread], hangingLine);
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
  using _environment = installFakeEnvironment([thread], hangingLine);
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

it("finds a newer text under the key of the thread that a draft has become", async () => {
  const thread = threadWithHistory("tab-grown", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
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
  restoreWaitingMessages(environmentThreadDetails.stateAtom, RELOAD_MS);
  await using _app = await openApp(inThread(thread).path);
  await expectNoticeAndSaved("typed there since");
  using _copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("saves a new thread's draft as unsent when it is given back", async () => {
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
  using _environment = installFakeEnvironment([]);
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
  using _environment = installFakeEnvironment([thread], hangingLine);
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
