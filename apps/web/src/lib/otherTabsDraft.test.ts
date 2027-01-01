import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// Read once before the tests: a tab then opens the store without waiting for all its files.
import "../composerDraftStore";
import { createMemoryStorage } from "./storage";

const STORAGE_KEY = "t3code:composer-drafts:v1";
const ref = scopeThreadRef(EnvironmentId.make("environment-tabs"), ThreadId.make("two-tabs"));
const key = scopedThreadKey(ref);
let storage: ReturnType<typeof createMemoryStorage>;

beforeEach(() => {
  storage = createMemoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", new EventTarget());
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** A fresh module is a tab of its own, which loads what is stored now. */
async function openTab() {
  vi.resetModules();
  return (await import("../composerDraftStore")).useComposerDraftStore.getState();
}
const save = () => vi.advanceTimersByTimeAsync(300);
const saved = () => JSON.parse(storage.getItem(STORAGE_KEY) as string).state.draftsByThreadKey[key];

it("keeps a text that another tab saved while a message of this one was sent", async () => {
  const first = await openTab();
  first.setPrompt(ref, "sent here");
  await save();
  const second = await openTab();
  const sent = Promise.withResolvers<void>();
  first.clearComposerContent(ref, { keepSavedUntil: sent.promise });
  await save();
  second.setPrompt(ref, "typed there");
  await save();
  sent.resolve();
  await save();
  expect(saved()?.prompt).toBe("typed there");
});

it("keeps a text that another tab saved when this one drops its last setting", async () => {
  const first = await openTab();
  first.setRuntimeMode(ref, "approval-required");
  await save();
  const second = await openTab();
  second.setPrompt(ref, "typed there");
  await save();
  first.setRuntimeMode(ref, null);
  await save();
  expect(saved()?.prompt).toBe("typed there");
});

it("keeps a text that another tab saved when only a setting changes here", async () => {
  const first = await openTab();
  first.setPrompt(ref, "typed here");
  await save();
  const second = await openTab();
  first.setRuntimeMode(ref, "approval-required");
  await save();
  expect(saved()).toMatchObject({ prompt: "typed here", runtimeMode: "approval-required" });
  second.setPrompt(ref, "typed there");
  await save();
  first.setRuntimeMode(ref, "full-access");
  await save();
  expect(saved()?.prompt).toBe("typed there");
  first.setPrompt(ref, "typed on here");
  await save();
  expect(saved()).toMatchObject({ prompt: "typed on here", runtimeMode: "full-access" });
});

it("takes its own sent text away, also with a picture that another tab added", async () => {
  const first = await openTab();
  first.setPrompt(ref, "begun here");
  await save();
  const image = {
    id: "picture",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 1,
    dataUrl: "data:image/png;base64,AA==",
  };
  const state = JSON.parse(storage.getItem(STORAGE_KEY) as string);
  state.state.draftsByThreadKey[key].attachments = [image];
  storage.setItem(STORAGE_KEY, JSON.stringify(state));
  first.setPrompt(ref, "finished here");
  await save();
  expect(saved()).toMatchObject({ prompt: "finished here", attachments: [{ id: "picture" }] });
  first.clearComposerContent(ref);
  await save();
  expect(saved()).toBeUndefined();
});

it("takes a sent text away that loading had completed", async () => {
  const seed = await openTab();
  seed.setPrompt(ref, "read this");
  await save();
  const state = JSON.parse(storage.getItem(STORAGE_KEY) as string);
  // Saved without a mark for the file in the text, which loading adds.
  state.state.draftsByThreadKey[key].files = [
    { id: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 1 },
  ];
  storage.setItem(STORAGE_KEY, JSON.stringify(state));
  const tab = await openTab();
  expect(tab.getComposerDraft(ref)?.prompt).not.toBe("read this");
  tab.clearComposerContent(ref);
  await save();
  expect(saved()).toBeUndefined();
});
