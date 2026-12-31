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
import { COMPOSER_DRAFT_STORAGE_KEY, DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { copiedComposerAttachmentFile } from "~/lib/copiedComposerAttachments";
import { appAtomRegistry } from "~/rpc/atomRegistry";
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
const pathOf = ({ id }: FakeThread) => `/${ENVIRONMENT_ID}/${id}`;
const fieldOf = ({ id }: FakeThread) =>
  useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, id))?.prompt ??
  "";
const sentMessages = () =>
  dispatchedCommands().flatMap((command) => (command.type === "message.dispatch" ? [command] : []));
const waitingKeys = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("t3code:waiting-message:"));
/** The line hangs: the server gets the message and nobody hears of it. */
const hangingLine = {
  acceptCommands: true,
  holdCommand: ({ type }: { readonly type: string }) => type === "message.dispatch",
};

// The sends of a closed page go on in this one, and 60 seconds after each its notice would stand in a
// later test. Their clock stops, as it does with a page that is really closed.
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

async function type(text: string) {
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  await expect.element(editor).toHaveTextContent(text);
}

const picturesOf = ({ id }: FakeThread) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, id))
    ?.images.map(({ name }) => name) ?? [];
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** Accepts every upload without sending its bytes. */
function acceptUploads(): Disposable {
  const stack = new DisposableStack();
  stack.use(
    answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
      Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.assetsCreateUrl, () =>
      Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
    ),
  );
  stack.use(vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200));
  stack.use(
    vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (this: XMLHttpRequest) {
      queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
    }),
  );
  return stack;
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

async function send(
  thread: FakeThread,
  text: string,
  typedAfter?: string,
  attach?: () => Promise<void>,
) {
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const before = sentMessages().length;
  // First, so that the picture stands beside the text and not in it.
  await attach?.();
  await type(text);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(before + 1));
  if (typedAfter !== undefined) await type(typedAfter);
  return sentMessages().at(-1)!.messageId;
}

/** A new page knows only what the browser stored, and its locks went with the closed one. */
async function reloadPage(threadStateAtom = environmentThreadDetails.stateAtom) {
  toastManager.close();
  window.dispatchEvent(new Event("beforeunload"));
  const waiting = waitingKeys().map((key) => [key, localStorage.getItem(key)!] as const);
  await useComposerDraftStore.persist.rehydrate();
  // The closed page no longer sees what its fields hold now.
  for (const [key, entry] of waiting) localStorage.setItem(key, entry);
  const locks = vi.spyOn(Navigator.prototype, "locks", "get").mockReturnValue(undefined as never);
  restoreWaitingMessages(threadStateAtom);
  locks.mockRestore();
}

const saveNow = () => window.dispatchEvent(new Event("beforeunload"));
const savedDrafts = () => localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!;

/** The server has the message after all. */
function pushMessage(thread: FakeThread, messageId: string, text: string) {
  const item = thread.items[0]!;
  pushThreadEvent({
    id: EventId.make(`event-${messageId}`),
    type: "turn-item.updated",
    threadId: thread.id,
    occurredAt: item.updatedAt,
    payload: { ...item, id: TurnItemId.make(`item-${messageId}`), messageId, text, ordinal: 9 },
  } as never);
}

it("gives each unconfirmed message back to its own thread, and none that did arrive", async () => {
  const [first, second, arrived] = ["wait-first", "wait-second", "wait-arrived"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread, FakeThread];
  let firstId: string;
  {
    using _environment = installFakeEnvironment([first, second, arrived], hangingLine);
    firstId = await send(first, "for the first");
    await send(second, "for the second");
    const arrivedId = await send(arrived, "did arrive");
    pushMessage(arrived, arrivedId, "did arrive");
    expect(waitingKeys()).toHaveLength(3);
    // A second tab must leave them alone while this page can still deliver them.
    expect((await navigator.locks.query()).held?.map(({ name }) => name)).toEqual(
      expect.arrayContaining(waitingKeys()),
    );
  }

  using _environment = installFakeEnvironment([first, second, arrived], hangingLine);
  await reloadPage();
  await using _app = await openApp(pathOf(first));
  await expect.element(editor).toHaveTextContent("for the first");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  expect([first, second, arrived].map(fieldOf)).toEqual(["for the first", "for the second", ""]);
  expect(sentMessages()).toEqual([]);

  // What the closed page had handed to the network can still come through.
  pushMessage(first, firstId, "for the first");
  await expect.element(editor).toHaveTextContent("");

  // Only that one is taken out, not the same words typed again.
  await type("for the first");
  pushMessage(first, "message-later", "another device goes on");
  await expect.element(page.getByText("another device goes on")).toBeVisible();
  await expect.element(editor).toHaveTextContent("for the first");
});

it.each(["typed", "arrived"])(
  "says that a message it gave back was not sent, until something is %s",
  async (what) => {
    const thread = threadWithHistory(`wait-says-so-${what}`, 1);
    using _environment = installFakeEnvironment([thread], hangingLine);
    const messageId = await send(thread, "nobody got this");
    await reloadPage();
    await using _app = await openApp(pathOf(thread));
    await expect.element(editor).toHaveTextContent("nobody got this");
    const notice = page.getByRole("dialog", { name: "Message not sent" });
    await expect.element(notice).toHaveTextContent("Message not sentnobody got this");
    expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();

    if (what === "typed") {
      await userEvent.click(editor);
      await cdp().send("Input.insertText", { text: "!" });
    } else pushMessage(thread, messageId, "it is there");
    await expect.element(notice).not.toBeInTheDocument();
    if (what === "typed") expect(fieldOf(thread)).toMatch(/!/);
    else expect(fieldOf(thread)).toBe("");
  },
);

it("empties the field with the notice when the message arrives after more than two minutes", async () => {
  const thread = threadWithHistory("wait-arrived-late", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  const messageId = await send(thread, "there in the end");
  afterTwoMinutes.length = 0;
  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  const notice = page.getByRole("dialog", { name: "Message not sent" });
  await expect.element(notice).toBeVisible();
  await vi.waitFor(() => expect(afterTwoMinutes).not.toEqual([]));
  for (const passed of afterTwoMinutes) passed();

  pushMessage(thread, messageId, "it is there");
  await expect.element(notice).not.toBeInTheDocument();
  expect(fieldOf(thread)).toBe("");
});

it("takes the bytes and the upload of a file that it gave back for no change of the person's", async () => {
  const thread = threadWithHistory("wait-file-again", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using _uploads = acceptUploads();
  {
    await using _app = await openApp(pathOf(thread));
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    await pickTextFile(thread);
    await userEvent.click(editor);
    await cdp().send("Input.insertText", { text: "read the notes" });
    // The text file stands in the field too.
    await vi.waitFor(() => expect(fieldOf(thread)).toContain("read the notes"));
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  }
  const [{ messageId }] = sentMessages() as [ReturnType<typeof sentMessages>[number]];
  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByRole("dialog", { name: "Message not sent" })).toBeVisible();

  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const store = useComposerDraftStore.getState();
  using close = vi.spyOn(toastManager, "close");
  const [file] = store.getComposerDraft(threadRef)!.files;
  // What a reload finds of a recording: first its name, and then its bytes.
  expect(file!.file).toBeNull();
  store.markFileUploadMissing(
    threadRef,
    file!.id,
    file!.uploadEnvironmentId!,
    file!.uploadedAttachmentId!,
  );
  store.restoreFileBytes(threadRef, file!.id, new File(["some notes"], "notes.txt"));
  expect(store.getComposerDraft(threadRef)!.files[0]!.file).not.toBeNull();
  store.setFileUpload(threadRef, file!.id, ENVIRONMENT_ID, "upload-again");
  expect(store.getComposerDraft(threadRef)!.files[0]).toMatchObject({
    uploadedAttachmentId: "upload-again",
  });
  await new Promise((resolve) => startTimer(resolve));
  expect(close).not.toHaveBeenCalled();

  pushMessage(thread, messageId, "it is there");
  await vi.waitFor(() => expect(fieldOf(thread)).toBe(""));
});

it("asks when the loaded end of the thread starts after the send", async () => {
  const [covered, cutOff] = ["wait-covered", "wait-cut-off"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread];
  using _environment = installFakeEnvironment([covered, cutOff], hangingLine);
  await send(covered, "surely not there");
  await send(cutOff, "maybe there");

  // The run from before the send is loaded in both, as the one with the latest to-do list always is.
  await reloadPage((ref) => {
    const state = appAtomRegistry.get(environmentThreadDetails.stateAtom(ref));
    const lastBefore = covered.items.at(-1)!.ordinal;
    const ordinal = ref.threadId === cutOff.id ? lastBefore + 1 : lastBefore;
    return Atom.make({
      ...state,
      history: {
        ...state.history,
        hasMoreHistory: true,
        historyCursor: "older",
        topSeam: { seamItemId: "seam", ordinal },
      },
    });
  });
  await using _app = await openApp(pathOf(covered));
  await expect.element(editor).toHaveTextContent("surely not there");
  await expect.element(page.getByText("Message may not have been sent")).toBeVisible();
  expect(fieldOf(cutOff)).toBe("");

  using _copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("leaves a given back text alone that got a picture before the message arrived", async () => {
  const thread = threadWithHistory("wait-picture", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  const messageId = await send(thread, "look at this");
  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(editor).toHaveTextContent("look at this");
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useComposerDraftStore.getState().addImage(threadRef, {
    type: "image",
    id: "picture",
    name: "picture.png",
    mimeType: "image/png",
    sizeBytes: 1,
    previewUrl: "data:image/png;base64,AAAA",
    file: new File(["x"], "picture.png", { type: "image/png" }),
  });

  pushMessage(thread, messageId, "it arrived after all");
  await expect.element(page.getByText("it arrived after all")).toBeVisible();
  await expect.element(editor).toHaveTextContent("look at this");
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.images).toHaveLength(1);
});

it("keeps a newer text in the field and offers the unsent one for copying", async () => {
  const thread = threadWithHistory("wait-newer", 1);
  {
    using _environment = installFakeEnvironment([thread], hangingLine);
    await send(thread, "sent first", "begun since");
  }

  using _environment = installFakeEnvironment([thread], hangingLine);
  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await expect.element(editor).toHaveTextContent("begun since");
  expect(waitingKeys()).toHaveLength(1);

  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("sent first");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  await expect.element(editor).toHaveTextContent("begun since");
});

/** The thread's state as the server gives it once another device has archived the thread. */
function archivedState(thread: FakeThread) {
  const state = appAtomRegistry.get(
    environmentThreadDetails.stateAtom(scopeThreadRef(ENVIRONMENT_ID, thread.id)),
  );
  return Atom.make({
    ...state,
    data: Option.map(state.data, (data) => ({
      ...data,
      thread: { ...data.thread, archivedAt: data.thread.updatedAt },
    })),
  });
}

it("gives a message whose thread was archived before the reload back whole, and says so", async () => {
  const thread = threadWithHistory("wait-archived", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using _uploads = acceptUploads();
  await send(thread, "for an archived one", undefined, () => pastePicture(thread));
  const archived = archivedState(thread);
  await reloadPage(() => archived);
  await using _app = await openApp("/");
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await expect.element(page.getByText("for an archived one")).toBeVisible();
  expect(fieldOf(thread)).toBe("for an archived one");
  expect(picturesOf(thread)).toEqual(["shot.png"]);
  // The field has it now: a reload while the notice stands must not put it back a second time.
  expect(waitingKeys()).toEqual([]);

  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("for an archived one");
  expect(fieldOf(thread)).toBe("for an archived one");
});

it("takes the message of an archived thread out of its field when it arrived after all", async () => {
  const thread = threadWithHistory("wait-archived-late", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  const messageId = await send(thread, "it was there");
  const archived = archivedState(thread);
  await reloadPage(() => archived);
  await using _app = await openApp("/");
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  expect(fieldOf(thread)).toBe("it was there");

  const state = appAtomRegistry.get(archived);
  appAtomRegistry.set(archived, {
    ...state,
    data: Option.map(state.data, (data) => ({
      ...data,
      messages: [...data.messages, { ...data.messages[0]!, id: messageId, role: "user" as const }],
    })),
  });
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(fieldOf(thread)).toBe(""));
});

it("withdraws the notice when the message arrives after all", async () => {
  const thread = threadWithHistory("wait-withdrawn", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  const messageId = await send(thread, "sent first", "begun since");
  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message not sent")).toBeVisible();

  pushMessage(thread, messageId, "it arrived after all");
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("begun since");
  expect(waitingKeys()).toEqual([]);
});

/** Sends the first message of a new thread, which the server neither starts nor knows. */
async function sendToNewThread(name: string, text: string) {
  const draftId = DraftId.make(`draft-${name}`);
  const threadId = ThreadId.make(`thread-${name}-new`);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });
  const launch = vi.fn(() => Effect.never);
  const stack = new DisposableStack();
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
  const unknownThread = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.fail(new Error("No such thread.")),
  );
  stack.use(installFakeEnvironment([]));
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
  {
    await using _app = await openApp(`/draft/${draftId}`);
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
    await type(text);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  }
  return { draftId, threadId, launch, unknownThread, [Symbol.dispose]: () => stack.dispose() };
}

it("gives the first message of a new thread back until the thread turns up", async () => {
  using started = await sendToNewThread("wait", "start something new");
  const { draftId, threadId, launch, unknownThread } = started;
  const messageId = waitingKeys()[0]!.split(":").at(-1)!;

  await reloadPage();
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(editor).toHaveTextContent("start something new");
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toBeNull();
  expect(launch).toHaveBeenCalledOnce();

  // The launch comes through after all, and the draft becomes its thread.
  unknownThread[Symbol.dispose]();
  const launched = threadWithHistory(threadId, 1);
  const [prompt, ...answer] = launched.items;
  using _launched = installFakeEnvironment([
    {
      ...launched,
      items: [
        { ...prompt!, messageId, text: "start something new" } as FakeThread["items"][number],
        ...answer,
      ],
    },
  ]);
  await expect.element(page.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
  await expect.element(editor).toHaveTextContent("");
  expect(fieldOf(launched)).toBe("");
});

it("does not call a new thread gone that was never made", async () => {
  using started = await sendToNewThread("never-made", "start something else");
  const { draftId, unknownThread } = started;
  using _unknown = unknownThread;
  useComposerDraftStore.getState().setPrompt(draftId, "begun since");

  await reloadPage();
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await expect.element(page.getByText(/^Your new draft was kept\./)).toBeVisible();
  await expect.element(page.getByText(/no longer available/)).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("begun since");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("start something else");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("names the files of an archived thread's message that a newer draft kept out", async () => {
  const thread = threadWithHistory("wait-archived-newer", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using _uploads = acceptUploads();
  await send(thread, "for an archived one", "begun since", () => pastePicture(thread));
  const archived = archivedState(thread);
  await reloadPage(() => archived);
  await using _app = await openApp("/");
  await expect
    .element(page.getByText("for an archived one Some attachments were not restored: shot.png"))
    .toBeVisible();
  using _copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("keeps the saved draft when storage refuses the sent message", async () => {
  const thread = threadWithHistory("wait-full", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  const setItem = Storage.prototype.setItem;
  const storage = vi.spyOn(Storage.prototype, "setItem");
  storage.mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith("t3code:waiting-message:")) {
      throw new DOMException("Full.", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  });
  await send(thread, "no room for this");
  await reloadPage();
  storage.mockRestore();
  expect(waitingKeys()).toEqual([]);
  await using _app = await openApp(pathOf(thread));
  await expect.element(editor).toHaveTextContent("no room for this");
});

it("gives a message back once the older part of its thread shows that it is missing", async () => {
  const thread = threadWithHistory("wait-late-history", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  await send(thread, "was never there");
  const state = appAtomRegistry.get(
    environmentThreadDetails.stateAtom(scopeThreadRef(ENVIRONMENT_ID, thread.id)),
  );
  const loadedFrom = (ordinal: number) => ({
    ...state,
    history: {
      ...state.history,
      hasMoreHistory: true,
      historyCursor: "older",
      topSeam: { seamItemId: "seam", ordinal },
    },
  });
  const lastBefore = thread.items.at(-1)!.ordinal;
  const loading = Atom.make(loadedFrom(lastBefore + 1));
  await reloadPage(() => loading);
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message may not have been sent")).toBeVisible();
  expect(fieldOf(thread)).toBe("");

  appAtomRegistry.set(loading, loadedFrom(lastBefore));
  await expect.element(editor).toHaveTextContent("was never there");
  await expect.element(page.getByText("Message may not have been sent")).not.toBeInTheDocument();
  expect(waitingKeys()).toEqual([]);
});

it("shows the text of a message whose thread is gone", async () => {
  const thread = threadWithHistory("wait-gone", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  await send(thread, "for a deleted one");
  const state = appAtomRegistry.get(
    environmentThreadDetails.stateAtom(scopeThreadRef(ENVIRONMENT_ID, thread.id)),
  );
  const gone = Atom.make({ ...state, status: "deleted" as const });
  await reloadPage(() => gone);
  await using _app = await openApp("/");
  await expect
    .element(page.getByText("This thread is no longer available: for a deleted one"))
    .toBeVisible();
  using _copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

/** Uploads that hang until they are told to go through or to fail. */
function hangingUploads() {
  let finish!: () => void;
  let fail!: () => void;
  let uploads = 0;
  const accepted = new Promise<boolean>((resolve) => {
    finish = () => resolve(true);
    fail = () => resolve(false);
  });
  const stack = new DisposableStack();
  stack.use(acceptUploads());
  stack.use(
    answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
      Effect.flatMap(
        Effect.promise(() => accepted),
        (accept) =>
          accept
            ? Effect.sync(() => ({
                attachmentId: `upload-${++uploads}`,
                relativeUrl: "/upload",
                expiresAt: 0,
              }))
            : Effect.die("No upload."),
      ),
    ),
  );
  return { finish, fail, [Symbol.dispose]: () => stack.dispose() };
}

const filesOf = ({ id }: FakeThread) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, id))
    ?.files.map(({ name }) => name) ?? [];

async function pickTextFile(thread: FakeThread) {
  const picked = new DataTransfer();
  picked.items.add(new File(["some notes"], "notes.txt", { type: "text/plain" }));
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  )!;
  input.files = picked.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(filesOf(thread)).toEqual(["notes.txt"]));
}

/** Presses Enter on a message whose files do not get through, then writes the next text. */
async function sendWhileUploading(thread: FakeThread, text: string, typedAfter?: string) {
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await pastePicture(thread);
  await pickTextFile(thread);
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  // The text file stands in the field too.
  await vi.waitFor(() => expect(fieldOf(thread)).toContain(text));
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("");
  if (typedAfter !== undefined) await type(typedAfter);
}

it("keeps nothing back of a message whose upload failed while the page was open", async () => {
  const thread = threadWithHistory("wait-upload-failed", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  await using _app = await openApp(pathOf(thread));
  await sendWhileUploading(thread, "sent with files");
  const [key] = waitingKeys();
  expect(key).toBeDefined();

  uploads.fail();
  await vi.waitFor(() => expect(editor.element().textContent).toContain("sent with files"));
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  expect((await navigator.locks.query()).held?.map(({ name }) => name)).not.toContain(key);
});

it("leaves a text alone that a second tab saves just when the upload is through", async () => {
  const thread = threadWithHistory("wait-upload-tab", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  await using _app = await openApp(pathOf(thread));
  await sendWhileUploading(thread, "sent with files");
  saveNow();
  const uploading = savedDrafts();
  expect(uploading).toContain("sent with files");

  uploads.finish();
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  await vi.waitFor(() =>
    expect(
      useComposerDraftStore.getState().sendingDraftsByThreadKey[
        scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id))
      ],
    ).toBeUndefined(),
  );
  // The second tab was emptied at Enter, and its save comes before this one's.
  localStorage.setItem(
    COMPOSER_DRAFT_STORAGE_KEY,
    uploading.replaceAll("sent with files", "begun in the other tab"),
  );
  saveNow();
  expect(savedDrafts()).toContain("begun in the other tab");
  expect(savedDrafts()).not.toContain("sent with files");
  // Its answer never comes, and the next test would find it.
  for (const key of waitingKeys()) localStorage.removeItem(key);
});

it("offers a message whose upload failed after a second tab had saved a newer text", async () => {
  const thread = threadWithHistory("wait-upload-both", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  {
    await using _app = await openApp(pathOf(thread));
    await sendWhileUploading(thread, "sent with files");
    saveNow();
    localStorage.setItem(
      COMPOSER_DRAFT_STORAGE_KEY,
      savedDrafts().replaceAll("sent with files", "begun in the other tab"),
    );
    uploads.fail();
    await vi.waitFor(() => expect(editor.element().textContent).toContain("sent with files"));
    saveNow();
    expect(savedDrafts()).toContain("begun in the other tab");
    expect(savedDrafts()).not.toContain("sent with files");
  }

  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  expect(fieldOf(thread)).toContain("begun in the other tab");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith(expect.stringContaining("sent with files"));
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("keeps what is added to a failed message that a second tab saves over", async () => {
  const thread = threadWithHistory("wait-upload-added", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  {
    await using _app = await openApp(pathOf(thread));
    // It comes back without the space at its end.
    await sendWhileUploading(thread, "sent with files ");
    saveNow();
    const other = savedDrafts().replaceAll("sent with files", "begun in the other tab");
    localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, other);
    uploads.fail();
    await vi.waitFor(() => expect(fieldOf(thread)).toContain("sent with files"));
    useComposerDraftStore
      .getState()
      .setPrompt(
        scopeThreadRef(ENVIRONMENT_ID, thread.id),
        fieldOf(thread)!.replace("sent with files", "sent with files and more"),
      );
    saveNow();
    expect(savedDrafts()).toContain("and more");
    // The next letter typed in the second tab.
    localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, other);
  }

  const [key] = waitingKeys();
  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  expect(fieldOf(thread)).toContain("begun in the other tab");
  // The server can only have the message as it was.
  pushMessage(thread, key!.split(":").at(-1)!, "the server has it");
  await expect.element(page.getByText("the server has it")).toBeVisible();
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith(expect.stringContaining("sent with files and more"));
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("says nothing of a failed message that was typed back and that the server has after all", async () => {
  const thread = threadWithHistory("wait-upload-back", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  await using _app = await openApp(pathOf(thread));
  await sendWhileUploading(thread, "sent with files");
  saveNow();
  const other = savedDrafts().replaceAll("sent with files", "begun in the other tab");
  localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, other);
  uploads.fail();
  await vi.waitFor(() => expect(fieldOf(thread)).toContain("sent with files"));
  const [ref, sent] = [scopeThreadRef(ENVIRONMENT_ID, thread.id), fieldOf(thread)!];
  const { setPrompt } = useComposerDraftStore.getState();
  setPrompt(ref, `${sent}x`);
  saveNow();
  setPrompt(ref, sent);
  saveNow();
  // The deleted letter is an edit too.
  expect(JSON.parse(savedDrafts()).state.draftsByThreadKey[scopedThreadKey(ref)].prompt).toBe(sent);

  const [key] = waitingKeys();
  pushMessage(thread, key!.split(":").at(-1)!, "the server has it");
  await expect.element(page.getByText("the server has it")).toBeVisible();
  // The first tab is closed, and this page is the second one.
  localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, other);
  await reloadPage();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  expect(fieldOf(thread)).toContain("begun in the other tab");
  expect(page.getByText("Message not sent").query()).toBeNull();
});

it("lets go of a failed message that a second tab saved over once its field is empty", async () => {
  const thread = threadWithHistory("wait-upload-changed", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  await using _app = await openApp(pathOf(thread));
  await sendWhileUploading(thread, "sent with files");
  saveNow();
  localStorage.setItem(
    COMPOSER_DRAFT_STORAGE_KEY,
    savedDrafts().replaceAll("sent with files", "begun in the other tab"),
  );
  uploads.fail();
  await vi.waitFor(() => expect(editor.element().textContent).toContain("sent with files"));
  expect(waitingKeys()).toHaveLength(1);
  useComposerDraftStore.getState().clearComposerContent(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("saves a failed message again when a second tab had emptied the field", async () => {
  const thread = threadWithHistory("wait-upload-emptied", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  {
    await using _app = await openApp(pathOf(thread));
    await sendWhileUploading(thread, "sent with files");
    saveNow();
    const drafts = JSON.parse(savedDrafts());
    delete drafts.state.draftsByThreadKey[
      scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id))
    ];
    localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(drafts));
    uploads.fail();
    await vi.waitFor(() => expect(editor.element().textContent).toContain("sent with files"));
    await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  }

  await reloadPage();
  expect(savedDrafts()).toContain("sent with files");
  expect(fieldOf(thread)).toContain("sent with files");
});

it("leaves a text saved that a second tab wrote after the message had left, when the server refuses it", async () => {
  const thread = threadWithHistory("wait-refused-both", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  await using _app = await openApp(pathOf(thread));
  await sendWhileUploading(thread, "refused in the end");
  saveNow();
  const other = savedDrafts().replaceAll("refused in the end", "begun over there since");
  uploads.finish();
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  await vi.waitFor(() => {
    saveNow();
    expect(savedDrafts()).not.toContain("refused in the end");
  });
  localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, other);

  await rejectPendingCommand("The message was refused.");
  await vi.waitFor(() => expect(fieldOf(thread)).toContain("refused in the end"));
  saveNow();
  expect(savedDrafts()).toContain("begun over there since");
  expect(savedDrafts()).not.toContain("refused in the end");
  // It is no edit, so nothing is saved over until it becomes one.
  expect(localStorage.getItem(waitingKeys()[0]!)).toContain("refused in the end");
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useComposerDraftStore.getState().setPrompt(ref, "changed");
  saveNow();
  expect(savedDrafts()).toContain("changed");
  useComposerDraftStore.getState().clearComposerContent(ref);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("keeps a message that this tab loaded before it left and another tab saved over since", async () => {
  const thread = threadWithHistory("wait-loaded-before", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  await send(thread, "sent from the first tab");
  // A third tab was opened while its files were uploading, so its field has it from the saved draft.
  useComposerDraftStore
    .getState()
    .setPrompt(scopeThreadRef(ENVIRONMENT_ID, thread.id), "sent from the first tab");
  saveNow();
  const over = savedDrafts().replaceAll("sent from the first tab", "begun in the second tab");
  expect(over).toContain("begun in the second tab");
  localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, over);
  // The first tab closes, and this one may give the message back.
  {
    using _locks = vi
      .spyOn(Navigator.prototype, "locks", "get")
      .mockReturnValue(undefined as never);
    restoreWaitingMessages(environmentThreadDetails.stateAtom);
  }
  expect(savedDrafts()).toContain("begun in the second tab");
  expect(waitingKeys()).toHaveLength(1);

  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  expect(fieldOf(thread)).toContain("begun in the second tab");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("sent from the first tab");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("saves a failed message when its entry has made room in full storage", async () => {
  const thread = threadWithHistory("wait-upload-full", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using uploads = hangingUploads();
  await using _app = await openApp(pathOf(thread));
  await sendWhileUploading(thread, "too much for the storage");
  const { setItem } = Storage.prototype;
  const refused = vi.fn();
  using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    name,
    value,
  ) {
    if (name === COMPOSER_DRAFT_STORAGE_KEY && waitingKeys().length > 0) {
      refused();
      throw new DOMException("Full.", "QuotaExceededError");
    }
    setItem.call(this, name, value);
  });
  localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
  uploads.fail();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  expect(refused).toHaveBeenCalled();
  // At once: nothing else of this page may happen before it is closed.
  expect(String(savedDrafts())).toContain("too much for the storage");
});

/** Lets the server refuse a message after the next text was typed, so that a notice alone has it. */
async function refuseBehindNewerText(thread: FakeThread, text: string) {
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await type(text);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  await type("begun since");
  await rejectPendingCommand("The message was refused.");
  const notice = page.getByRole("dialog", { name: "Message not sent" });
  await expect.element(notice).toBeVisible();
  expect(fieldOf(thread)).toBe("begun since");
  return notice;
}

it("keeps a refused message that only its notice has over a reload", async () => {
  const thread = threadWithHistory("wait-refused-newer", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  {
    await using _app = await openApp(pathOf(thread));
    await refuseBehindNewerText(thread, "refused by the server");
  }

  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await expect.element(editor).toHaveTextContent("begun since");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("refused by the server");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("forgets a refused message when its notice is closed", async () => {
  const thread = threadWithHistory("wait-refused-closed", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  await using _app = await openApp(pathOf(thread));
  const notice = await refuseBehindNewerText(thread, "refused and let go");
  const [key = "none"] = waitingKeys();
  expect(localStorage.getItem(key)).toContain("refused and let go");
  await userEvent.click(notice.getByRole("button", { name: "Dismiss notification" }));
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  // Another tab need not wait for it any more.
  await vi.waitFor(async () =>
    expect((await navigator.locks.query()).held?.map(({ name }) => name)).not.toContain(key),
  );
});

it("forgets a refused message once its text was copied", async () => {
  const thread = threadWithHistory("wait-refused-copied", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  await using _app = await openApp(pathOf(thread));
  const notice = await refuseBehindNewerText(thread, "refused and sent again");
  expect(waitingKeys()).toHaveLength(1);
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await notice.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith("refused and sent again");
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  await expect.element(notice).not.toBeInTheDocument();
});

it("keeps a refused message whose copy failed, and its notice", async () => {
  const thread = threadWithHistory("wait-refused-uncopied", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  await using _app = await openApp(pathOf(thread));
  const notice = await refuseBehindNewerText(thread, "refused and not copied");
  using _copy = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied."));
  using _older = vi.spyOn(document, "execCommand").mockReturnValue(false);
  await notice.getByText("Copy message", { exact: true }).click();
  await expect
    .element(page.getByText("Failed to copy failed message to the clipboard.").first())
    .toBeVisible();
  expect(waitingKeys()).toHaveLength(1);
  expect(page.getByText("Message not sent").elements()).toHaveLength(1);
  // It would wait on in the tests after this one.
  toastManager.close();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("keeps the picture of a copied message when the copy of a later one fails", async () => {
  const thread = threadWithHistory("wait-refused-pictures", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using _uploads = acceptUploads();
  let uploads = 0;
  using _ids = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.sync(() => ({
      attachmentId: `upload-${++uploads}`,
      relativeUrl: "/upload",
      expiresAt: 0,
    })),
  );
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const notice = page.getByRole("dialog", { name: "Message not sent" });
  using _copy = vi
    .spyOn(navigator.clipboard, "write")
    .mockResolvedValueOnce()
    .mockRejectedValue(new Error("Denied."));
  using _text = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied."));
  using _older = vi.spyOn(document, "execCommand").mockReturnValue(false);
  const refuseAndCopy = async (text: string, next: string) => {
    const before = sentMessages().length;
    await pastePicture(thread);
    await userEvent.click(editor);
    await cdp().send("Input.insertText", { text });
    // The picture and the text before stand in the field too.
    await vi.waitFor(() => expect(fieldOf(thread)).toContain(text));
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(before + 1));
    await type(next);
    await rejectPendingCommand("The message was refused.");
    await notice.getByText("Copy message", { exact: true }).click();
  };

  await refuseAndCopy("the first", "the second");
  await expect.element(notice).not.toBeInTheDocument();
  expect(copiedComposerAttachmentFile(ENVIRONMENT_ID, "upload-1")?.name).toBe("shot.png");

  await refuseAndCopy("with a picture too", "the third");
  await expect
    .element(page.getByText("Failed to copy failed message to the clipboard.").first())
    .toBeVisible();
  // The clipboard still has the first message, and pasting it asks for this file.
  expect(copiedComposerAttachmentFile(ENVIRONMENT_ID, "upload-1")?.name).toBe("shot.png");
  toastManager.close();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

// These two come last: the uploads of their closed page hang on and keep the queue full.
it("offers a message whose files were still uploading when the next text was typed", async () => {
  const thread = threadWithHistory("wait-upload-newer", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using _uploads = hangingUploads();
  {
    await using _app = await openApp(pathOf(thread));
    await sendWhileUploading(thread, "sent with files", "begun since");
  }
  expect(sentMessages()).toEqual([]);

  await reloadPage();
  await using _app = await openApp(pathOf(thread));
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await expect
    .element(page.getByText(/Some attachments were not restored: shot\.png, notes\.txt$/))
    .toBeVisible();
  await expect.element(editor).toHaveTextContent("begun since");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith(expect.stringContaining("sent with files"));
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("shows a message whose files were still uploading in its field again, and only there", async () => {
  const thread = threadWithHistory("wait-upload-field", 1);
  using _environment = installFakeEnvironment([thread], hangingLine);
  using _uploads = hangingUploads();
  {
    await using _app = await openApp(pathOf(thread));
    await sendWhileUploading(thread, "sent with files");
    expect(waitingKeys()).toHaveLength(1);
  }

  await reloadPage();
  // Without asking the server, which may still hang.
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  await using _app = await openApp(pathOf(thread));
  await vi.waitFor(() => expect(editor.element().textContent).toContain("sent with files"));
  expect([picturesOf(thread), filesOf(thread)]).toEqual([["shot.png"], ["notes.txt"]]);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});
