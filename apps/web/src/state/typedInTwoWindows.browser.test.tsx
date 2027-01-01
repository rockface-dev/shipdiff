import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  readStoredComposerDraftState,
  useComposerDraftStore,
} from "~/composerDraftStore";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { emptyDataUrl, keepPicture, readKeptPicture } from "../lib/keptPictures";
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

const TYPED_KEY = "t3code:typed-in-this-window:v1";
const FAILED_KEY = "t3code:waiting-message:v1:failed-before-the-reload";
const NOT_OLD = Date.UTC(2100, 0);
const editor = page.getByTestId("composer-editor");
const refOf = ({ id }: FakeThread) => scopeThreadRef(ENVIRONMENT_ID, id);
const typedIn = threadWithHistory("typed-in-this-window", 1);
/** Its message failed before the reload, and another window then saved a text over it. */
const failedIn = threadWithHistory("failed-in-this-window", 1);
/** Its text had a picture before the reload. */
const picturedIn = threadWithHistory("pictured-in-this-window", 1);
const pictureOf = (id: string) => {
  const file = new File([`the bytes of ${id}`], `${id}.png`, { type: "image/png" });
  return { id, name: file.name, mimeType: file.type, sizeBytes: file.size, file };
};
const saveNow = () => window.dispatchEvent(new Event("beforeunload"));
const savedDrafts = () => JSON.parse(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!).state;
const savedText = (thread: FakeThread) =>
  savedDrafts().draftsByThreadKey[scopedThreadKey(refOf(thread))]?.prompt;
const rememberedText = (thread: FakeThread) =>
  sessionStorage.getItem(`${TYPED_KEY}:${scopedThreadKey(refOf(thread))}`) ?? "";
const dispatched = () => dispatchedCommands().filter(({ type }) => type === "message.dispatch");

let started = false;
/** This page is a window that was reloaded: what it had, and what another one has saved since. */
async function startAfterReload() {
  if (started) return;
  started = true;
  const saveAll = (...texts: readonly string[]) => {
    for (const [index, thread] of [typedIn, failedIn, picturedIn].entries()) {
      useComposerDraftStore.getState().setPrompt(refOf(thread), texts[index]!);
    }
    saveNow();
    return savedDrafts().draftsByThreadKey;
  };
  const mine = saveAll("typed here", "failed here", "pictured here");
  const { file, ...picture } = pictureOf("before");
  expect(await keepPicture({ ...picture, file })).toBe(true);
  mine[scopedThreadKey(refOf(picturedIn))].attachments = [
    { ...picture, dataUrl: emptyDataUrl(picture.mimeType) },
  ];
  saveAll("saved over there", "saved over there too", "saved over there as well");
  sessionStorage.setItem(TYPED_KEY, String(NOT_OLD));
  for (const [key, draft] of Object.entries(mine)) {
    sessionStorage.setItem(`${TYPED_KEY}:${key}`, JSON.stringify({ draft, at: NOT_OLD }));
  }
  const draftKey = scopedThreadKey(refOf(failedIn));
  const failed = {
    messageId: FAILED_KEY.split(":").at(-1),
    threadRef: refOf(failedIn),
    draftKey,
    lastOrdinal: null,
    sentAt: NOT_OLD,
    draft: mine[draftKey],
  };
  localStorage.setItem(FAILED_KEY, JSON.stringify(failed));
  await useComposerDraftStore.persist.rehydrate();
  restoreWaitingMessages(environmentThreadDetails.stateAtom);
}

async function openThread(thread: FakeThread) {
  await startAfterReload();
  const app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`).first()).toBeVisible();
  return app;
}

it("shows what was typed here in its field again, and lets go of it once it is sent", async () => {
  using _environment = installFakeEnvironment([typedIn, failedIn], { acceptCommands: true });
  await using _app = await openThread(typedIn);
  await expect.element(editor).toHaveTextContent("typed here");
  saveNow();
  expect(savedText(typedIn)).toBe("saved over there");

  await userEvent.click(editor);
  await userEvent.keyboard("{End}");
  await cdp().send("Input.insertText", { text: " and on" });
  await expect.element(editor).toHaveTextContent("typed here and on");
  saveNow();
  expect(savedText(typedIn)).toBe("typed here and on");
  expect(rememberedText(typedIn)).toContain("typed here and on");

  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(dispatched()).toHaveLength(1));
  await vi.waitFor(() => {
    saveNow();
    expect(rememberedText(typedIn)).not.toContain("typed here");
  });
  expect(savedText(typedIn) ?? "").toBe("");
});

it("shows a message that failed here in its field again, without a notice, and sends it once", async () => {
  using _environment = installFakeEnvironment([typedIn, failedIn], { acceptCommands: true });
  await using _app = await openThread(failedIn);
  await expect.element(editor).toHaveTextContent("failed here");
  // It stays written down while another window may save over it.
  await vi.waitFor(async () =>
    expect((await navigator.locks.query()).held?.map(({ name }) => name)).toContain(FAILED_KEY),
  );
  expect(page.getByText("Message not sent").query()).toBeNull();
  saveNow();
  expect(savedText(failedIn)).toBe("saved over there too");

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(localStorage.getItem(FAILED_KEY)).toBeNull());
  await vi.waitFor(() => expect(dispatched()).toHaveLength(1));
  await expect.element(editor).toHaveTextContent("");
  expect(page.getByText("Message not sent").query()).toBeNull();
});

it("brings a picture back with its bytes, and keeps those of one that is added", async () => {
  await startAfterReload();
  const images = () => useComposerDraftStore.getState().getComposerDraft(refOf(picturedIn))?.images;
  expect(images()?.map(({ id }) => id)).toEqual(["before"]);
  await vi.waitFor(async () =>
    expect(await images()?.[0]?.file.text()).toBe("the bytes of before"),
  );
  expect(savedText(picturedIn)).toBe("saved over there as well");

  const { file, ...added } = pictureOf("added");
  const image = { type: "image", previewUrl: "", ...added, file } as const;
  const record = { ...added, dataUrl: `data:image/png;base64,${btoa("the bytes of added")}` };
  const drafts = useComposerDraftStore.getState();
  drafts.addImages(refOf(picturedIn), [image]);
  await drafts.appendPersistedAttachments(refOf(picturedIn), [image], [record]);
  // The saved draft has the bytes itself, until another window saves over it.
  const saved = readStoredComposerDraftState()?.draftsByThreadKey;
  expect(saved?.[scopedThreadKey(refOf(picturedIn))]?.attachments).toContainEqual(record);
  expect(rememberedText(picturedIn)).toContain('"id":"added"');
  await vi.waitFor(async () =>
    expect(await (await readKeptPicture(added))?.text()).toBe("the bytes of added"),
  );
});
