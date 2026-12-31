import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { serializeComposerImages } from "~/components/chat/composerImagePersistence";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  hydrateImagesFromPersisted,
  type PersistedComposerImageAttachment,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "~/composerDraftStore";
import {
  addPreparingComposerImages,
  joinPreparedImagesToDraft,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { snapshotComposerSend } from "~/components/ChatView.logic";
import { prepareTurnAttachments, restoreComposerDraft } from "~/components/chat/chatViewSend";
import { usePromptStashStore } from "~/promptStashStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { useAttachmentUploadStore } from "./attachmentUploadQueue";
import { environmentThreadDetails } from "../state/threads";
import { restoreWaitingMessages } from "../state/waitingMessages";
import { readFileAsDataUrl } from "./imageCompression";
import { emptyDataUrl, keepPicture, pictureKey, readKeptPicture } from "./keptPictures";
import { forgetVoiceRecording, saveVoiceRecording } from "./voiceRecordingStore";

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

/** Noise does not compress: about 0.9 MB, and six of them do not fit into local storage. */
async function screenshot(name: string): Promise<File> {
  const canvas = new OffscreenCanvas(550, 550);
  const context = canvas.getContext("2d")!;
  const pixels = context.createImageData(550, 550);
  for (let at = 0; at < pixels.data.length; at += 65_536) {
    crypto.getRandomValues(pixels.data.subarray(at, at + 65_536));
  }
  for (let at = 3; at < pixels.data.length; at += 4) pixels.data[at] = 255;
  context.putImageData(pixels, 0, 0);
  return new File([await canvas.convertToBlob({ type: "image/png" })], name, { type: "image/png" });
}

const digest = async (file: Blob) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())).toString();

const sentMessages = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch" ? [command.attachments.map(({ name }) => name)] : [],
  );

/** A thread whose composer holds pictures and a text, and what its server received. */
async function unsentPictures(threadId: string, count = 6, lineHangs = false) {
  localStorage.clear();
  const thread = threadWithHistory(threadId, 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const draft = () => useComposerDraftStore.getState().getComposerDraft(ref);
  const uploaded: Blob[] = [];
  const server = { answersUploads: true };
  let uploads = 0;
  const stack = new DisposableStack();
  stack.use(
    installFakeEnvironment([thread], {
      acceptCommands: true,
      holdCommand: ({ type }) => lineHangs && type === "message.dispatch",
    }),
  );
  stack.use(
    answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
      Effect.sync(() => ({
        attachmentId: `upload-${++uploads}`,
        relativeUrl: "/upload",
        expiresAt: 0,
      })),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.assetsCreateUrl, () =>
      Effect.succeed({ relativeUrl: "/upload", expiresAt: 0 }),
    ),
  );
  stack.use(vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200));
  stack.use(
    vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
      this: XMLHttpRequest,
      body,
    ) {
      uploaded.push(body as Blob);
      if (server.answersUploads)
        queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
    }),
  );
  const open = async () => {
    const app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    return app;
  };
  const files = await Promise.all(
    [1, 2, 3, 4, 5, 6].slice(0, count).map((n) => screenshot(`shot-${n}.png`)),
  );
  {
    await using _app = await open();
    const picked = new DataTransfer();
    for (const file of files) picked.items.add(file);
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    )!;
    input.files = picked.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await eventually(() => expect(draft()?.images).toHaveLength(count));
    await userEvent.click(page.getByTestId("composer-editor"));
    await cdp().send("Input.insertText", { text: "What is wrong here?" });
    // Local storage takes one and refuses six, which then stand in the other place.
    await eventually(async () => {
      expect(draft()?.persistedAttachments).toHaveLength(count === 6 ? 0 : count);
      expect(draft()?.nonPersistedImageIds).toHaveLength(count === 6 ? 6 : 0);
      if (count < 6) return;
      for (const image of draft()!.images) expect(await readKeptPicture(image)).not.toBeNull();
    });
  }
  return {
    draft,
    ref,
    server,
    open,
    uploaded,
    digests: await Promise.all(files.map(digest)),
    /** A new page knows only what the browser stored. */
    reload: async () => {
      window.dispatchEvent(new Event("beforeunload"));
      await useComposerDraftStore.persist.rehydrate();
      useAttachmentUploadStore.setState({ uploadsByImageId: {} });
      uploaded.length = 0;
    },
    [Symbol.dispose]: () => stack.dispose(),
  };
}

it("brings pictures that do not fit into the saved draft back after a reload, and sends them", async () => {
  using test = await unsentPictures("pictures-come-back");
  await test.reload();
  // A save long after this one clears what nothing names, and keeps what the draft names.
  {
    using _clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2099-01-01T00:00:00.000Z"));
    saveVoiceRecording(new File(["x"], "recording-later.wav"));
  }

  await using _app = await test.open();
  await eventually(async () => {
    const images = test.draft()!.images;
    expect(await Promise.all(images.map(({ file }) => digest(file)))).toEqual(test.digests);
  });
  await eventually(() => expect(test.uploaded).toHaveLength(6));
  expect((await Promise.all(test.uploaded.map(digest))).toSorted()).toEqual(
    test.digests.toSorted(),
  );

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  await eventually(() =>
    expect(sentMessages()).toEqual([[1, 2, 3, 4, 5, 6].map((n) => `shot-${n}.png`)]),
  );
});

it("does not send a picture without its bytes to a server that takes no uploads", async () => {
  const mimeType = "image/png";
  const record = { id: "picture-no-bytes", name: "shot.png", mimeType, sizeBytes: 30_000 };
  await expect(
    prepareTurnAttachments({
      environmentId: ENVIRONMENT_ID,
      attachments: hydrateImagesFromPersisted([{ ...record, dataUrl: emptyDataUrl(mimeType) }]),
      usesAttachmentUploads: false,
      draftTarget: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("picture-no-bytes")),
    }),
  ).rejects.toThrow("'shot.png' failed to upload. Original file is no longer available");
});

it("sends nothing without a picture whose bytes are gone, until the person removes it", async () => {
  using test = await unsentPictures("picture-is-gone");
  const [gone] = test.draft()!.images;
  forgetVoiceRecording(pictureKey(gone!));
  await eventually(async () => expect(await readKeptPicture(gone!)).toBeNull());
  await test.reload();

  await using app = await test.open();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect
    .element(
      page
        .getByText("Attachment 'shot-1.png' failed to upload. Original file is no longer available")
        .first(),
    )
    .toBeVisible();
  expect(sentMessages()).toEqual([]);
  expect(test.draft()?.prompt).toContain("What is wrong here?");
  expect(test.draft()?.images).toHaveLength(6);

  app.container.querySelector<HTMLButtonElement>('button[aria-label="Remove shot-1.png"]')!.click();
  await eventually(() => expect(test.draft()?.images).toHaveLength(5));
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await eventually(() =>
    expect(sentMessages()).toEqual([[2, 3, 4, 5, 6].map((n) => `shot-${n}.png`)]),
  );
});

it.each([
  ["a saved picture", false],
  ["a picture that was still being encoded for the draft", true],
])(
  "brings a sent message that no server confirmed back after the reload, with %s",
  async (_, early) => {
    using test = await unsentPictures(`picture-was-sent-${early}`, 1, true);
    {
      await using _app = await test.open();
      await eventually(() => expect(test.uploaded.length).toBeGreaterThan(0));
      await userEvent.click(page.getByTestId("composer-editor"));
      if (early) useComposerDraftStore.getState().clearPersistedAttachments(test.ref);
      await userEvent.keyboard("{Enter}");
      await eventually(() => expect(sentMessages()).toEqual([["shot-1.png"]]));
      expect(test.draft()?.images ?? []).toEqual([]);
    }
    await test.reload();
    {
      // The locks of a closed page go with it.
      using _locks = vi
        .spyOn(Navigator.prototype, "locks", "get")
        .mockReturnValue(undefined as never);
      restoreWaitingMessages(environmentThreadDetails.stateAtom);
    }
    await using _app = await test.open();
    await expect
      .element(page.getByTestId("composer-editor"))
      .toHaveTextContent("What is wrong here?");
    await eventually(async () => {
      const images = test.draft()?.images ?? [];
      expect(await Promise.all(images.map(({ file }) => digest(file)))).toEqual(test.digests);
    });
  },
);

/** A draft with a picture as a new page finds it: only the record is saved, or its bytes too when they had room. */
async function savedPicture(id: string, hasRoom = false) {
  localStorage.clear();
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
  const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(id));
  const store = useComposerDraftStore.getState();
  const draft = () => useComposerDraftStore.getState().getComposerDraft(ref)!;
  const picture = (size: number) =>
    new File([crypto.getRandomValues(new Uint8Array(size))], `${id}.png`, { type: "image/png" });
  /** What the open composer does whenever the draft's pictures change. */
  const save = async () => {
    const { images, persistedAttachments } = draft();
    await store.syncPersistedAttachments(
      ref,
      await serializeComposerImages(images, persistedAttachments),
    );
  };
  const reload = async () => {
    window.dispatchEvent(new Event("beforeunload"));
    await useComposerDraftStore.persist.rehydrate();
  };
  const refusePictures = () => {
    const setItem = Storage.prototype.setItem;
    return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (value.length > 20_000) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
  };
  const file = picture(30_000);
  {
    using _full = hasRoom ? null : refusePictures();
    const record: PersistedComposerImageAttachment = {
      id,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      dataUrl: await readFileAsDataUrl(file),
    };
    store.addImages(ref, hydrateImagesFromPersisted([record]), { allowDuplicates: true });
    store.setPrompt(ref, "first text");
    await save();
    const kept = async () => (await readKeptPicture(draft().images[0]!)) !== null;
    if (!hasRoom) await eventually(async () => expect(await kept()).toBe(true));
    await reload();
  }
  await eventually(async () => {
    expect(await digest(draft().images[0]!.file)).toBe(await digest(file));
  });
  return { ref, store, draft, picture, save, reload, refusePictures };
}

it("brings an edited picture back that does not fit either", async () => {
  const id = "picture-edited";
  const { ref, store, draft, picture, save, reload, refusePictures } = await savedPicture(id);
  const edited = picture(40_000);
  {
    using _full = refusePictures();
    expect(store.replaceImageFile(ref, id, edited)).toBe(true);
    await save();
    await eventually(() =>
      expect(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toContain('"sizeBytes":40000'),
    );
    await reload();
  }
  await eventually(async () => {
    expect(await digest(draft().images[0]!.file)).toBe(await digest(edited));
  });
});

it("keeps a picture whose entry another tab has replaced, and finds its bytes again", async () => {
  const { ref, store, draft, reload } = await savedPicture("picture-entry-gone", true);
  const [image] = draft().images;
  const before = await digest(image!.file);
  // As a message does that is written down without the bytes of its pictures.
  expect(await keepPicture(image!)).toBe(true);
  const saved = localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!;
  const elsewhere = saved.replace(/draft-image:v1:[\w-]+/, "draft-image:v1:gone");
  expect(elsewhere).not.toBe(saved);
  localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, elsewhere);
  await useComposerDraftStore.persist.rehydrate();
  store.setPrompt(ref, "first text and more");
  await reload();
  expect(draft().prompt).toBe("first text and more");
  await eventually(async () => expect(await digest(draft().images[0]!.file)).toBe(before));
});

it("leaves a newer text of another tab alone when it only reads a picture back", async () => {
  const id = "picture-two-tabs";
  const { ref, store, draft, picture, save, reload } = await savedPicture(id);
  const stored = localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!;
  expect(stored).toContain("first text");
  localStorage.setItem(
    COMPOSER_DRAFT_STORAGE_KEY,
    stored.replace("first text", "newer text of the other tab"),
  );
  await save();
  await reload();
  expect(draft().prompt).toBe("newer text of the other tab");

  // An edit of the picture is still one.
  await eventually(() => expect(draft().images[0]!.file.size).toBe(30_000));
  const edited = picture(40_000);
  store.replaceImageFile(ref, id, edited);
  await save();
  await reload();
  await eventually(async () => {
    expect(await digest(draft().images[0]!.file)).toBe(await digest(edited));
  });
});

it.each([
  ["sent the draft and typed the next message", "sent"],
  ["removed the picture and typed on", "removed"],
  ["edited the picture and typed on", "edited"],
] as const)(
  "leaves the draft of another tab alone that %s, when this tab only opens it",
  async (_, form) => {
    const id = `picture-opened-${form}`;
    const { draft, picture, save } = await savedPicture(id, true);
    expect(draft().persistedAttachments[0]!.dataUrl.length).toBeGreaterThan(30_000);

    const newer = `newer text, ${form}`;
    const edited = picture(40_000);
    const editedUrl = await readFileAsDataUrl(edited);
    const saved = JSON.parse(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!);
    for (const other of Object.values<{ prompt: string; attachments: object[] }>(
      saved.state.draftsByThreadKey,
    )) {
      other.prompt = newer;
      if (form === "edited") {
        Object.assign(other.attachments[0]!, { sizeBytes: 40_000, dataUrl: editedUrl });
      } else other.attachments = [];
    }
    const left = JSON.stringify(saved);
    localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, left);

    // Opening the thread: the composer saves the pictures that this tab still remembers.
    const [image] = draft().images;
    await save();
    await eventually(async () => expect(await readKeptPicture(image!)).not.toBeNull());
    // Resolves once its bytes are known to stand there, for which the drafts are saved again.
    expect(await keepPicture(image!)).toBe(true);
    window.dispatchEvent(new Event("beforeunload"));
    const [now] = Object.values<{ prompt: string; attachments: { sizeBytes: number }[] }>(
      JSON.parse(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!).state.draftsByThreadKey,
    );
    expect(now!.prompt).toBe(newer);
    expect(now!.attachments.map(({ sizeBytes }) => sizeBytes)).toEqual(
      form === "edited" ? [40_000] : [],
    );
  },
);

it.each([
  ["that finished preparing after the person left the thread", "prepared"],
  ["of a failed send that was put back", "put-back"],
] as const)("keeps a picture %s, while that thread is not open", async (_, form) => {
  const id = `picture-closed-${form}`;
  const { ref, store, draft, picture, reload } = await savedPicture(id, true);
  const flush = () => window.dispatchEvent(new Event("beforeunload"));
  let [image] = draft().images;
  if (form === "prepared") {
    const file = picture(40_000);
    image = { ...image!, id: `${id}-late`, sizeBytes: file.size, file };
    joinPreparedImagesToDraft(() => store.addImage(ref, image!));
  } else {
    const sent = snapshotComposerSend({ ...draft(), sendableTerminalContexts: [] });
    await store.clearComposerContent(ref, { keepSavedUntil: Promise.resolve() });
    await eventually(() => {
      flush();
      expect(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain(id);
    });
    restoreComposerDraft(ref, sent);
  }
  flush();
  await eventually(async () => expect(await readKeptPicture(image!)).not.toBeNull());
  expect(await keepPicture(image!)).toBe(true);
  {
    // A pause in typing saves too, and does not read the picture again.
    using read = vi.spyOn(FileReader.prototype, "readAsDataURL");
    for (const text of ["typed", "typed on"]) {
      store.setPrompt(ref, text);
      flush();
    }
    await readKeptPicture(image!);
    expect(read).not.toHaveBeenCalled();
  }
  const expected = await digest(image!.file);
  await reload();
  await eventually(async () => {
    expect(await digest(draft().images.at(-1)!.file)).toBe(expected);
  });
});

it("saves an edit that has exactly the size of the picture before it", async () => {
  const id = "picture-same-size";
  const { ref, store, draft, picture, save, reload } = await savedPicture(id, true);
  const edited = picture(30_000);
  store.replaceImageFile(ref, id, edited);
  await save();
  await reload();
  await eventually(async () => {
    expect(await digest(draft().images[0]!.file)).toBe(await digest(edited));
  });
});

it("keeps the bytes of a picture that only a stashed prompt names", async () => {
  const file = new File([crypto.getRandomValues(new Uint8Array(1_000))], "stashed.png");
  const nobodys = { id: "picture-of-nobody", sizeBytes: file.size };
  void keepPicture({ id: "picture-stashed", sizeBytes: file.size, file });
  void keepPicture({ ...nobodys, file });
  const record = {
    id: "picture-stashed",
    name: file.name,
    mimeType: "image/png",
    sizeBytes: file.size,
  };
  usePromptStashStore.setState({
    entries: [
      {
        id: "stash",
        createdAt: "2026-01-01T00:00:00.000Z",
        prompt: "later",
        attachments: [{ ...record, dataUrl: "data:image/png;base64," }],
        droppedImageNames: [],
      },
    ],
  });
  await eventually(async () => {
    expect(await readKeptPicture(record)).not.toBeNull();
    expect(await readKeptPicture(nobodys)).not.toBeNull();
  });
  using _clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2099-01-01T00:00:00.000Z"));
  saveVoiceRecording(new File(["x"], "recording-later.wav"));
  await eventually(async () => expect(await readKeptPicture(nobodys)).toBeNull());
  expect(await readKeptPicture(record)).not.toBeNull();
  usePromptStashStore.setState({ entries: [] });
});

it("keeps the bytes of a picture that only a waiting message names", async () => {
  const file = new File([crypto.getRandomValues(new Uint8Array(1_000))], "waits.png");
  const record = { id: "picture-waits", name: file.name, mimeType: "image/png", sizeBytes: 1_000 };
  const nobodys = { id: "picture-nobody-waits-for", sizeBytes: file.size };
  void keepPicture({ ...record, file });
  void keepPicture({ ...nobodys, file });
  await eventually(async () => {
    expect(await readKeptPicture(record)).not.toBeNull();
    expect(await readKeptPicture(nobodys)).not.toBeNull();
  });
  const key = "t3code:waiting-message:v1:waits";
  const draft = { prompt: "", attachments: [{ ...record, dataUrl: "data:image/png;base64," }] };
  localStorage.setItem(key, JSON.stringify({ messageId: "waits", sentAt: 0, draft }));
  using _clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2099-01-01T00:00:00.000Z"));
  saveVoiceRecording(new File(["x"], "recording-much-later.wav"));
  await eventually(async () => expect(await readKeptPicture(nobodys)).toBeNull());
  expect(await readKeptPicture(record)).not.toBeNull();
  localStorage.removeItem(key);
});

it("keeps an edit that did not fit over the older version, also once there is room again", async () => {
  const id = "picture-edited-room";
  const { ref, store, draft, picture, save, reload, refusePictures } = await savedPicture(id);
  await save();
  expect(draft().persistedAttachments).toHaveLength(1);
  const edited = picture(40_000);
  store.replaceImageFile(ref, id, edited);
  {
    using _full = refusePictures();
    await save();
  }
  store.setPrompt(ref, "typed after the edit");
  await eventually(() =>
    expect(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toContain('"sizeBytes":40000'),
  );
  await reload();
  expect(draft().prompt).toBe("typed after the edit");
  await eventually(async () => {
    expect(await digest(draft().images[0]!.file)).toBe(await digest(edited));
  });
});

it("keeps another tab's edit of a picture when this tab adds one to the same draft", async () => {
  const id = "picture-edited-elsewhere";
  const { ref, store, draft, picture, save, reload } = await savedPicture(id);
  await save();
  const edited = picture(40_000);
  void keepPicture({ id, sizeBytes: edited.size, file: edited });
  await eventually(async () =>
    expect(await readKeptPicture({ id, sizeBytes: edited.size })).not.toBeNull(),
  );
  const stored = JSON.parse(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!);
  for (const { attachments } of Object.values<{ attachments: object[] }>(
    stored.state.draftsByThreadKey,
  )) {
    Object.assign(attachments[0]!, { sizeBytes: 40_000, dataUrl: "data:image/png;base64," });
  }
  localStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(stored));

  const added = picture(20_000);
  const [image] = draft().images;
  store.addImage(ref, { ...image!, id: `${id}-added`, sizeBytes: added.size, file: added });
  await save();
  store.setPrompt(ref, "typed in this tab");
  await reload();
  expect(draft().prompt).toBe("typed in this tab");
  await eventually(async () => {
    expect(await Promise.all(draft().images.map(({ file }) => digest(file)))).toEqual([
      await digest(edited),
      await digest(added),
    ]);
  });
});

it("does not save a queued message with a picture whose bytes are gone", async () => {
  localStorage.clear();
  const history = threadWithHistory("picture-queued-edit", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  const thread = { ...history, runs: [...history.runs, queuedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await userEvent.click(page.getByLabelText("Edit queued message"));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Queued message");
  const [gone] = hydrateImagesFromPersisted([
    {
      id: "picture-queued-gone",
      name: "gone.png",
      mimeType: "image/png",
      sizeBytes: 1_000,
      dataUrl: "data:image/png;base64,",
    },
  ]);
  const target = queuedRunEditDraftId(scopeThreadRef(ENVIRONMENT_ID, thread.id), queuedRun.id);
  useComposerDraftStore.getState().addImage(target, gone!);
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("Retry or remove failed uploads before saving.").first())
    .toBeVisible();
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("queued-run.edit");
});

it("keeps a picture that was still being prepared when the person sent it", async () => {
  using test = await unsentPictures("picture-was-prepared", 1);
  await using _app = await test.open();
  await eventually(() => expect(test.uploaded.length).toBeGreaterThan(0));
  test.server.answersUploads = false;
  const file = await screenshot("late.png");
  const targetKey = scopedThreadKey(test.ref);
  const late = { ...test.draft()!.images[0]!, id: "picture-late", name: file.name, file };
  addPreparingComposerImages(targetKey, [{ ...late, hidden: false }]);
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  {
    // As slow as on a busy computer: the send goes on before the draft has the picture's text form.
    const read = FileReader.prototype.readAsDataURL;
    using _slow = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
      this: FileReader,
      blob,
    ) {
      setTimeout(() => read.call(this, blob), 300);
    });
    joinPreparedImagesToDraft(() =>
      useComposerDraftStore.getState().addImage(test.ref, { ...late, sizeBytes: file.size }),
    );
    removePreparingComposerImages(targetKey, new Set([late.id]));
    await eventually(() => expect(test.draft()?.images ?? []).toEqual([]));
    expect(sentMessages()).toEqual([]);
    await eventually(async () =>
      expect(await readKeptPicture({ id: late.id, sizeBytes: file.size })).not.toBeNull(),
    );
  }
  await test.reload();
  await eventually(async () => {
    const images = test.draft()?.images ?? [];
    expect(await Promise.all(images.map((image) => digest(image.file)))).toEqual([
      ...test.digests,
      await digest(file),
    ]);
  });
});
