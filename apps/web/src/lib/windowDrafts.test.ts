import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// Read once before the tests: a window then opens the store without waiting for all its files.
import {
  type ComposerThreadTarget,
  DraftId,
  type useComposerDraftStore,
} from "../composerDraftStore";
import { createMemoryStorage } from "./storage";

const DRAFTS_KEY = "t3code:composer-drafts:v1";
const TYPED_KEY = "t3code:typed-in-this-window:v1";
const DAY_MS = 24 * 60 * 60_000;
const environmentId = EnvironmentId.make("environment-windows");
const ref = scopeThreadRef(environmentId, ThreadId.make("two-windows"));
/** A thread that is not started, and the thread that it becomes. */
const draftId = DraftId.make("draft-two-windows");
const startedRef = scopeThreadRef(environmentId, ThreadId.make("started"));
const projectRef = scopeProjectRef(environmentId, ProjectId.make("project"));
const elsewhere = scopeProjectRef(EnvironmentId.make("environment-2"), ProjectId.make("project-2"));
type Drafts = ReturnType<typeof useComposerDraftStore.getState>;
type Act = (drafts: Drafts) => void;
let shared: ReturnType<typeof createMemoryStorage>;

beforeEach(() => {
  shared = createMemoryStorage();
  vi.stubGlobal("localStorage", shared);
  vi.stubGlobal("window", new EventTarget());
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** As a browser has it: what it holds are its own keys. */
function createWindowStorage(held: Readonly<Record<string, string>> = {}) {
  const methods = {
    getItem: (name: string) => storage[name] ?? null,
    setItem: (name: string, value: string) => void (storage[name] = value),
    removeItem: (name: string) => void delete storage[name],
  };
  const storage: Record<string, string> = Object.assign(Object.create(methods), held);
  return storage as Record<string, string> & typeof methods;
}

/** A fresh module is a window. With the storage of an earlier one it is that window, reloaded. */
async function openWindow(own = createWindowStorage()) {
  vi.resetModules();
  vi.stubGlobal("sessionStorage", own);
  const { clearComposerDraftsEnvironment, useComposerDraftStore: store } =
    await import("../composerDraftStore");
  const { restoreTypedHere } = await import("./windowDrafts");
  restoreTypedHere();
  await vi.advanceTimersByTimeAsync(300);
  return {
    own,
    start: restoreTypedHere,
    removes: clearComposerDraftsEnvironment,
    draft: (target: ComposerThreadTarget = ref) => store.getState().getComposerDraft(target),
    shows: (target: ComposerThreadTarget = ref) =>
      store.getState().getComposerDraft(target)?.prompt ?? "",
    session: () => store.getState().getDraftSession(draftId),
    leadsTo: () => store.getState().getPromotedDraftRedirect(draftId),
    /** What a person does there, and the save that follows. */
    does: async (...acts: Act[]) => {
      vi.stubGlobal("sessionStorage", own);
      for (const act of acts) {
        act(store.getState());
        await vi.advanceTimersByTimeAsync(300);
      }
    },
  };
}
type Opened = Awaited<ReturnType<typeof openWindow>>;
const reloaded = ({ own }: Opened) => openWindow(own);
const types =
  (text: string, target: ComposerThreadTarget = ref): Act =>
  (drafts) =>
    drafts.setPrompt(target, text);
const sends =
  (target: ComposerThreadTarget = ref): Act =>
  (drafts) =>
    drafts.clearComposerContent(target, { keepSavedUntil: Promise.resolve() });
const attaches =
  (name: string, target: ComposerThreadTarget = ref): Act =>
  (drafts) => {
    const file = new File(["bytes"], name, { type: "image/png" });
    const picture = { id: name, name, mimeType: "image/png", sizeBytes: 5, file } as const;
    drafts.addImages(target, [{ type: "image", previewUrl: "", ...picture }]);
  };
const attachesFile =
  (name: string): Act =>
  (drafts) => {
    const upload = { uploadedAttachmentId: `at-${name}`, uploadEnvironmentId: environmentId };
    const file = { id: name, name, mimeType: "text/plain", sizeBytes: 5, file: null, ...upload };
    drafts.addFiles(ref, [{ type: "file", ...file }], { appendReference: true });
  };
const saved = () => JSON.parse(shared.getItem(DRAFTS_KEY) as string).state;
/** The saved text of the draft, and the computer that it would go to. */
const savedPair = () => [
  saved().draftsByThreadKey[draftId]?.prompt,
  saved().draftThreadsByThreadKey[draftId]?.environmentId,
];
const movesTo =
  (place: typeof projectRef): Act =>
  (drafts) =>
    drafts.setDraftThreadContext(draftId, { projectRef: place });
const savedText = (key = scopedThreadKey(ref)) => saved().draftsByThreadKey[key]?.prompt;
const beginsDraft: Act = (drafts) =>
  drafts.setProjectDraftThreadId(projectRef, draftId, { threadId: startedRef.threadId });
/** The server has the thread, so its draft moves into the thread's own field. */
const isStarted: Act = (drafts) => {
  drafts.markDraftThreadPromoting(draftId, startedRef);
  drafts.finalizePromotedDraftThread(draftId);
};

it.each([
  ["has typed over it", [types("typed in one")], "typed in one", "typed in one"],
  ["has emptied its own", [types("typed in one"), types("")], undefined, ""],
  ["has sent its own", [types("typed in one"), sends()], undefined, "typed in two, and more"],
  ["has typed on after a send", [types("one"), sends(), types("next")], "next", "next"],
])("a text survives each reload of its window when another one %s", async (...row) => {
  const [, acts, left, inOne] = row;
  const one = await openWindow();
  let two = await openWindow();
  await two.does(types("typed in two"));
  two = await reloaded(two);
  await one.does(...acts);
  for (let reload = 0; reload < 3; reload++) {
    two = await reloaded(two);
    expect(two.shows()).toBe("typed in two");
    // Showing it again is no edit: what the other window has saved stays.
    expect(savedText()).toBe(left);
  }
  await two.does(types("typed in two, and more"));
  expect(savedText()).toBe("typed in two, and more");
  expect((await reloaded(one)).shows()).toBe(inOne);
});

it("keeps a field empty that was emptied here, and what another window saved there", async () => {
  const one = await openWindow();
  let two = await openWindow();
  await two.does(types("typed in two"));
  await one.does(types("typed in one"));
  await two.does(types(""));
  for (let reload = 0; reload < 2; reload++) {
    two = await reloaded(two);
    expect(two.shows()).toBe("");
    expect(savedText()).toBe("typed in one");
  }
  expect((await openWindow()).shows()).toBe("typed in one");
});

it("leaves another window's text saved when a setting changes here, or the text is sent", async () => {
  const one = await openWindow();
  let two = await openWindow();
  await two.does(types("typed in two"));
  await one.does(types("typed in one"));
  two = await reloaded(two);
  // The app does this too, when the thread has the setting already.
  await two.does((drafts) => drafts.setRuntimeMode(ref, "approval-required"));
  expect(savedText()).toBe("typed in one");
  two = await reloaded(two);
  expect(two.shows()).toBe("typed in two");
  await two.does(sends());
  expect(two.shows()).toBe("");
  expect(savedText()).toBe("typed in one");
});

it("leaves a field that was only loaded, or sent from, to what is saved", async () => {
  const one = await openWindow();
  await one.does(types("from one"));
  let two = await openWindow();
  await one.does(types("changed by one"));
  two = await reloaded(two);
  expect(two.shows()).toBe("changed by one");
  await two.does(types("sent from two"), sends());
  await one.does(types("one goes on"));
  two = await reloaded(two);
  expect(two.shows()).toBe("one goes on");
});

it("leaves a message on its way to the saved draft, and remembers it again when it failed", async () => {
  const one = await openWindow();
  const two = await openWindow();
  await two.does(types("the message"));
  const upload = Promise.withResolvers<void>();
  await two.does((drafts) => drafts.clearComposerContent(ref, { keepSavedUntil: upload.promise }));
  await one.does(types("typed in one"));
  expect((await openWindow(createWindowStorage(two.own))).shows()).toBe("typed in one");
  await two.does(() => upload.resolve(), types("the message"));
  await one.does(types("typed over it"));
  expect((await reloaded(two)).shows()).toBe("the message");
});

it.each([
  ["a picture", attaches("pic.png"), "images"],
  ["a file", attachesFile("notes.txt"), "files"],
] as const)("remembers %s added to a text that was only loaded", async (_what, add, list) => {
  const one = await openWindow();
  await one.does(types("the same text"));
  let two = await openWindow();
  await two.does(add);
  const text = two.shows();
  await one.does(types("changed by one"), types("the same text"));
  two = await reloaded(two);
  expect(two.shows()).toBe(text);
  expect(two.draft()?.[list]).toHaveLength(1);
});

it("shows the draft of a new thread, with its project, that another window discarded", async () => {
  const one = await openWindow();
  await one.does(beginsDraft, types("begun in one", draftId));
  let two = await openWindow();
  await two.does(types("typed in two", draftId));
  await one.does((drafts) => drafts.clearDraftThread(draftId));
  // Nobody could open the saved text without its project.
  expect(savedText(draftId)).toBe("typed in two");
  const three = await openWindow();
  expect([three.shows(draftId), three.session()?.projectId]).toEqual(["typed in two", "project"]);
  await three.does((drafts) => drafts.clearDraftThread(draftId));
  expect(savedText(draftId)).toBeUndefined();

  two = await reloaded(two);
  expect([two.shows(draftId), two.session()?.projectId]).toEqual(["typed in two", "project"]);
  expect(savedText(draftId)).toBeUndefined();
  await two.does(types("typed on in two", draftId));
  const four = await openWindow();
  expect([four.shows(draftId), four.session()?.projectId]).toEqual(["typed on in two", "project"]);
});

it("shows a text with its own project when another window moved the draft to another computer", async () => {
  const one = await openWindow();
  await one.does(beginsDraft, types("begun in one", draftId));
  let two = await openWindow();
  await two.does(types("typed in two", draftId));
  await one.does(movesTo(elsewhere), types("for the other computer", draftId));
  for (let reload = 0; reload < 2; reload++) {
    two = await reloaded(two);
    expect(two.shows(draftId)).toBe("typed in two");
    expect(two.session()).toMatchObject(projectRef);
    expect(savedPair()).toEqual(["for the other computer", elsewhere.environmentId]);
  }
  // Another draft that is saved here takes nothing along.
  await two.does(types("in another thread"));
  expect(savedPair()).toEqual(["for the other computer", elsewhere.environmentId]);
  await two.does(types("typed on in two", draftId));
  expect(savedPair()).toEqual(["typed on in two", environmentId]);
});

it.each(["for the other computer", "begun in one"])(
  "a setting that changes here leaves %j with the project where another window moved it",
  async (text) => {
    const one = await openWindow();
    await one.does(beginsDraft, types("begun in one", draftId));
    const two = await openWindow();
    await one.does(movesTo(elsewhere), types(text, draftId));
    // As the control for the access mode does it.
    const runtimeMode = "approval-required";
    await two.does((drafts) => {
      drafts.setRuntimeMode(draftId, runtimeMode);
      drafts.setDraftThreadContext(draftId, { runtimeMode });
    });
    expect(savedPair()).toEqual([text, elsewhere.environmentId]);
    const three = await openWindow();
    expect(three.shows(draftId)).toBe(text);
    expect(three.session()).toMatchObject(elsewhere);
    // With the same text in both, it is the setting of this draft.
    if (text === "begun in one") expect(three.session()).toMatchObject({ runtimeMode });
    // A person who moves it here as well moves only the text that stands here.
    await two.does(movesTo(projectRef), types("typed in two", draftId));
    expect(savedPair()).toEqual(["typed in two", environmentId]);
  },
);

it("keeps the place of a draft whose text is erased here after another window took a picture out", async () => {
  const one = await openWindow();
  await one.does(beginsDraft, attaches("a.png", draftId), attaches("b.png", draftId));
  await one.does(types("a caption", draftId));
  const two = await openWindow();
  await one.does(
    (drafts) => drafts.setDraftThreadContext(draftId, { branch: "release" }),
    (drafts) => drafts.removeImage(draftId, "a.png"),
  );
  await two.does(types("", draftId));
  const { prompt, attachments } = saved().draftsByThreadKey[draftId];
  expect([prompt, attachments.length]).toEqual(["", 1]);
  expect(saved().draftThreadsByThreadKey[draftId].branch).toBeNull();
});

it("saves another branch in the only window, also for a text that loading has completed", async () => {
  const seed = await openWindow();
  await seed.does(beginsDraft, types("read this", draftId));
  const state = JSON.parse(shared.getItem(DRAFTS_KEY) as string);
  // Saved without a mark for the file in the text, which loading adds.
  state.state.draftsByThreadKey[draftId].files = [
    { id: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 1 },
  ];
  shared.setItem(DRAFTS_KEY, JSON.stringify(state));
  const only = await openWindow();
  expect(only.shows(draftId)).not.toBe("read this");
  await only.does((drafts) => drafts.setDraftThreadContext(draftId, { branch: "release" }));
  expect(saved().draftThreadsByThreadKey[draftId].branch).toBe("release");
});

it("does not put a draft over the text of the thread that it became", async () => {
  const one = await openWindow();
  await one.does(beginsDraft, types("begun in one", draftId));
  let two = await openWindow();
  await two.does(types("typed in two", draftId));
  await one.does(sends(draftId), isStarted, types("the next in one", startedRef));
  const startedKey = scopedThreadKey(startedRef);
  expect([savedText(draftId), savedText(startedKey)]).toEqual(["typed in two", "the next in one"]);

  // A new window has typed neither. The thread's own text stays, and the other one stays saved.
  const three = await openWindow();
  await three.does(isStarted);
  expect(three.shows(startedRef)).toBe("the next in one");
  expect([savedText(draftId), savedText(startedKey)]).toEqual(["typed in two", "the next in one"]);

  // The window that it was typed in shows it, and the thread's text stays saved.
  two = await reloaded(two);
  await two.does(isStarted);
  for (let reload = 0; reload < 2; reload++) {
    expect(two.shows(startedRef)).toBe("typed in two");
    expect(two.session()).toBeNull();
    expect(savedText(startedKey)).toBe("the next in one");
    if (reload === 0) expect(two.leadsTo()).toEqual(startedRef);
    two = await reloaded(two);
  }
  // Sent from there, it does not come back as a draft.
  await two.does(sends(startedRef));
  expect(savedText(draftId)).toBeUndefined();
});

it("forgets the texts of a computer that is removed, as signing out does", async () => {
  const one = await openWindow();
  await one.does(types("typed in one"), beginsDraft, types("begun in one", draftId));
  expect(JSON.stringify(one.own)).toContain("typed in one");
  await one.does(() => one.removes(environmentId));
  expect(JSON.stringify(one.own)).not.toMatch(/typed in one|begun in one/);
  expect((await reloaded(one)).shows()).toBe("");
});

it("does not bring back a text that was cleared while this window slept", async () => {
  let two = await openWindow();
  const other = scopeThreadRef(elsewhere.environmentId, startedRef.threadId);
  await two.does(types("typed in two"), beginsDraft, types("begun in two", draftId));
  await two.does(types("for the other computer", other));
  const one = await openWindow();
  await vi.advanceTimersByTimeAsync(1000);
  await one.does(types("typed in one"), () => one.removes(environmentId));
  two = await reloaded(two);
  expect([two.shows(), two.shows(draftId)]).toEqual(["", ""]);
  expect(JSON.stringify(two.own)).not.toMatch(/typed in two|begun in two/);
  expect(two.shows(other)).toBe("for the other computer");
  // What is typed after that is remembered again.
  await two.does(types("after that"));
  expect((await reloaded(two)).shows()).toBe("after that");
});

it("does not bring it back either when the storage had no room until it was cleared", async () => {
  let two = await openWindow();
  await two.does(types("typed in two"));
  const one = await openWindow();
  const { setItem } = shared;
  const full = vi.spyOn(shared, "setItem").mockImplementation((name, value) => {
    if (name !== DRAFTS_KEY && String(shared.getItem(DRAFTS_KEY)).includes("typed in two")) {
      throw new DOMException("No room", "QuotaExceededError");
    }
    return setItem(name, value);
  });
  await one.does(() => one.removes(environmentId));
  full.mockRestore();
  two = await reloaded(two);
  expect(two.shows()).toBe("");
});

it("clears what another window saved beside a text that is back, with its computer", async () => {
  const one = await openWindow();
  await one.does(beginsDraft, types("begun in one", draftId));
  let two = await openWindow();
  await two.does(types("typed in two"), types("begun in two", draftId));
  await one.does(types("typed in one"), types("typed on in one", draftId));
  two = await reloaded(two);
  expect([two.shows(), two.shows(draftId)]).toEqual(["typed in two", "begun in two"]);
  expect([savedText(), savedText(draftId)]).toEqual(["typed in one", "typed on in one"]);
  await two.does(() => two.removes(environmentId));
  expect(shared.getItem(DRAFTS_KEY)).not.toMatch(/typed|begun/);
});

it("shows the same in a duplicated tab and in the first one", async () => {
  const one = await openWindow();
  const two = await openWindow();
  await two.does(types("typed in two"));
  await one.does(types("typed in one"));
  const twin = await openWindow(createWindowStorage(two.own));
  expect(twin.shows()).toBe("typed in two");
  await twin.does(types("changed in the copy"));
  expect((await reloaded(two)).shows()).toBe("typed in two");
});

it("does nothing when it is started a second time", async () => {
  const one = await openWindow();
  const two = await openWindow();
  await two.does(types("typed in two"));
  await one.does(types("typed in one"));
  const again = await reloaded(two);
  await again.does(types("typed on"), () => again.start());
  expect(again.shows()).toBe("typed on");
  expect((await reloaded(again)).shows()).toBe("typed on");
});

it.each([
  ["of a window that was closed 31 days ago", (text: string) => text, 31 * DAY_MS],
  ["that is not JSON", () => "{", 0],
  ["of another version", () => JSON.stringify({ draft: { text: "typed in two" } }), 0],
  ["with nothing in it", () => "null", 0],
  ["that does not say when it was typed", () => "{}", 0],
])("shows what is saved when its record is one %s", async (_what, change, later) => {
  const one = await openWindow();
  const two = await openWindow();
  await two.does(types("typed in two"));
  await one.does(types("typed in one"));
  const name = `${TYPED_KEY}:${scopedThreadKey(ref)}`;
  two.own.setItem(name, change(two.own.getItem(name) as string));
  vi.setSystemTime(Date.now() + later);
  const again = await reloaded(two);
  expect(again.shows()).toBe("typed in one");
  expect(two.own.getItem(name)).toBeNull();
  await again.does(types("typed anew"));
  expect(savedText()).toBe("typed anew");
});

it("still saves the drafts when the window's own storage refuses everything", async () => {
  const refuse = () => {
    throw new Error("No storage in this window.");
  };
  const own = { getItem: refuse, setItem: refuse, removeItem: refuse };
  const one = await openWindow(own as never);
  await one.does(types("typed without it"));
  expect(savedText()).toBe("typed without it");
  expect((await openWindow()).shows()).toBe("typed without it");
});
