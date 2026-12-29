// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the phone's files exist only in the app.
import { expect, it, vi } from "vite-plus/test";

const phone = vi.hoisted(() => ({ full: true, saved: "", alert: vi.fn() }));

vi.mock("../ui/uikit.ts", () => ({ alert: phone.alert }));
vi.mock("../connection/environmentOwnedData.ts", () => ({ clearWhenEnvironmentRemoved: () => {} }));
vi.mock("../platform/native.ts", () => ({
  t3Platform: () => ({
    readDocumentFile: async () => undefined,
    writeDocumentFile: async (_name: string, contents: string) => {
      if (phone.full) throw new Error("No space left on device");
      phone.saved = contents;
    },
  }),
}));
vi.mock("./attachmentCache.ts", async () => ({
  discardAttachmentFiles: () => {},
  keepAttachmentFiles: async () => {},
  SavedDraftAttachment: (await import("effect/Schema")).Struct({}),
}));
vi.mock("./registry.ts", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));

import { flushComposerDrafts, setComposerDraftText } from "./composerDrafts.ts";

async function type(text: string) {
  setComposerDraftText("environment:thread", text);
  await flushComposerDrafts();
  await vi.dynamicImportSettled();
}

it("says once that a draft is not saved, and again only after a save has worked", async () => {
  await type("The storage");
  await vi.waitFor(() => expect(phone.alert).toHaveBeenCalledOnce());
  expect(phone.alert).toHaveBeenCalledWith(
    "Drafts are kept in this session, but could not be saved on this device.",
    "",
  );
  await type("The storage is full");
  expect(phone.alert).toHaveBeenCalledOnce();

  phone.full = false;
  await type("There is room");
  expect(phone.saved).toContain("There is room");
  expect(phone.alert).toHaveBeenCalledOnce();

  phone.full = true;
  await type("Full again");
  await vi.waitFor(() => expect(phone.alert).toHaveBeenCalledTimes(2));
});
