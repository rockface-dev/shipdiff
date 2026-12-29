import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { serializeComposerImages } from "~/components/chat/composerImagePersistence";
import {
  hydrateImagesFromPersisted,
  type PersistedComposerImageAttachment,
  useComposerDraftStore,
} from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { toastManager } from "../components/ui/toast";
import { pictureKey, readKeptPicture } from "./keptPictures";
import { saveVoiceRecording } from "./voiceRecordingStore";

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

/** Megabytes are read and written here: a busy computer needs more than the usual second. */
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

/** Fills local storage, by default to the last character, as other things of the page can. */
function fillStorage(room = 1): void {
  for (let size = 1_000_000; size >= room; size = Math.floor(size / 2)) {
    try {
      for (let n = 0; ; n++) localStorage.setItem(`filler-${size}-${n}`, "x".repeat(size));
    } catch {
      // This size no longer fits; a smaller one may.
    }
  }
}

const reload = async () => {
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
};
const draftOf = (threadId: string) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(threadId)));

const refOf = (threadId: string) => scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(threadId));
/** Types a text of the thread's own: one that another test left behind proves nothing. */
function typeLongText(threadId: string, about = threadId): string {
  const text = `a long thought of ${about} `.repeat(100);
  useComposerDraftStore.getState().setPrompt(refOf(threadId), text);
  return text;
}
const savedDrafts = () => localStorage.getItem("t3code:composer-drafts:v1");

/** Drafts with saved pictures, and a storage with no room for more. */
async function savedPictures(threadId: string, ids: string[]) {
  localStorage.clear();
  const bytes = crypto.getRandomValues(new Uint8Array(60_000));
  const records: PersistedComposerImageAttachment[] = ids.map((id) => ({
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    sizeBytes: bytes.length,
    dataUrl: `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`,
  }));
  const store = useComposerDraftStore.getState();
  const add = async () => {
    const images = hydrateImagesFromPersisted(records);
    store.addImages(refOf(threadId), images, { allowDuplicates: true });
    await store.syncPersistedAttachments(refOf(threadId), records);
  };
  await add();
  expect(draftOf(threadId)?.persistedAttachments).toHaveLength(ids.length);
  return {
    bytes,
    add,
    comeBack: () =>
      eventually(async () => {
        const images = draftOf(threadId)!.images;
        expect(images.map(({ id }) => id)).toEqual(ids);
        for (const { file } of images) {
          expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
        }
      }),
  };
}

// The first of all: a notice that another test raises waits for the next page that opens.
it("warns when there is no picture left to move, and saves the text once there is room", async () => {
  localStorage.clear();
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  const thread = threadWithHistory("room-none", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await cdp().send("Input.insertText", { text: "a" });
  await eventually(() =>
    expect(localStorage.getItem("t3code:composer-drafts:v1")).toContain(thread.id),
  );
  const notice = page.getByText("Draft not saved");
  expect(notice.elements()).toHaveLength(0);

  fillStorage();
  const text = "a long thought ".repeat(20);
  await cdp().send("Input.insertText", { text });
  await expect.element(notice.first()).toBeVisible();

  localStorage.clear();
  await cdp().send("Input.insertText", { text: "!" });
  await eventually(() => expect(savedDrafts()).toContain(`${text}!`));
  await reload();
  expect(draftOf(thread.id)?.prompt).toContain(text);
});

it("saves a typed text when the pictures of another draft fill the storage, and keeps these", async () => {
  const pictures = await savedPictures("room-pictures", ["room-one", "room-two"]);
  using told = vi.spyOn(toastManager, "add");
  fillStorage();
  const text = typeLongText("room-text");
  await eventually(() => expect(savedDrafts()).toContain(text));
  expect(told).not.toHaveBeenCalled();
  await reload();
  expect(draftOf("room-text")?.prompt).toBe(text);
  await pictures.comeBack();
});

it("gives no picture up while other bytes stand under its id", async () => {
  const pictures = await savedPictures("room-refused", ["room-refused"]);
  const kept = { id: "room-refused", sizeBytes: pictures.bytes.length };
  saveVoiceRecording(new File([new Uint8Array(kept.sizeBytes)], "older.png"), pictureKey(kept));
  await eventually(async () => expect(await readKeptPicture(kept)).not.toBeNull());
  {
    using _refused = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    using told = vi.spyOn(toastManager, "add");
    fillStorage();
    const text = typeLongText("room-refused-text");
    await eventually(() =>
      expect(told.mock.calls.length > 0 || savedDrafts()?.includes(text)).toBe(true),
    );
  }
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("filler-")) localStorage.removeItem(key);
  }
  await reload();
  await pictures.comeBack();
});

it("saves a picture again that comes back after its moved bytes were cleared", async () => {
  const pictures = await savedPictures("room-undo", ["room-undo"]);
  const kept = { id: "room-undo", sizeBytes: pictures.bytes.length };
  fillStorage();
  const text = typeLongText("room-undo-text");
  await eventually(() => expect(savedDrafts()).toContain(text));

  useComposerDraftStore.getState().removeImage(refOf("room-undo"), "room-undo");
  await eventually(() => expect(savedDrafts()).not.toContain("room-undo.png"));
  {
    using _clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2099-01-01T00:00:00.000Z"));
    saveVoiceRecording(new File(["x"], "recording-later.wav"));
    await eventually(async () => expect(await readKeptPicture(kept)).toBeNull());
  }
  await pictures.add();
  await eventually(() => expect(savedDrafts()).toContain("room-undo.png"));
  await reload();
  await pictures.comeBack();
});

it.each([
  ["the edit", false],
  ["the older version when the database refuses the edit", true],
])("after an edit of a moved picture while nothing fits, brings back %s", async (_, refused) => {
  const id = `room-edited-${refused}`;
  const pictures = await savedPictures(id, [id]);
  fillStorage();
  const before = typeLongText(`${id}-text`, `${id} before`);
  await eventually(() => expect(savedDrafts()).toContain(before));
  fillStorage(1_000);

  const edited = crypto.getRandomValues(new Uint8Array(50_000));
  {
    const put = IDBObjectStore.prototype.put;
    using _database = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value,
      key,
    ) {
      if (refused && value.file.size === edited.length) throw new DOMException("full");
      return put.call(this, value, key);
    });
    const store = useComposerDraftStore.getState();
    const file = new File([edited], `${id}.png`, { type: "image/png" });
    expect(store.replaceImageFile(refOf(id), id, file)).toBe(true);
    await store.syncPersistedAttachments(
      refOf(id),
      await serializeComposerImages(draftOf(id)!.images, draftOf(id)!.persistedAttachments),
    );
    const after = typeLongText(`${id}-text`, `${id} after`);
    await eventually(() => {
      expect(savedDrafts()).toContain(after);
      const saved = new RegExp(`"id":"${id}"[^}]*"sizeBytes":${refused ? 60_000 : 50_000}`);
      expect(savedDrafts()).toMatch(saved);
    });
  }
  await reload();
  await eventually(async () => {
    const [image] = draftOf(id)!.images;
    expect(new Uint8Array(await image!.file.arrayBuffer())).toEqual(
      refused ? pictures.bytes : edited,
    );
  });
});
