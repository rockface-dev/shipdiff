// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the phone's files exist only in the app.
import { expect, it, vi } from "vite-plus/test";

const phone = vi.hoisted(() => ({ full: true, saved: "", alert: vi.fn() }));

vi.mock("../components/ui/Dialog", () => ({ alert: phone.alert }));
vi.mock("expo-file-system", () => ({
  Directory: class {
    create() {}
  },
  File: class {
    exists = false;
    create() {}
    moveSync() {}
    write(contents: string) {
      if (phone.full) throw new Error("No space left on device");
      phone.saved = contents;
    }
  },
  Paths: { document: {} },
}));
vi.mock("./assets", () => ({ assetEnvironment: {} }));
vi.mock("./attachments", () => ({ attachmentEnvironment: {} }));
vi.mock("./session", () => ({ environmentSession: {} }));

import { flushComposerDrafts, setComposerDraftText } from "./use-composer-drafts";

async function type(text: string) {
  setComposerDraftText("environment:thread", text);
  // Longer than the pause that a save waits for.
  await vi.advanceTimersByTimeAsync(5_000);
  await vi.dynamicImportSettled();
}

it("says once that a draft is not saved, and again only after a save has worked", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await type("The storage");
  await vi.waitFor(() => expect(phone.alert).toHaveBeenCalledOnce());
  expect(phone.alert).toHaveBeenCalledWith(
    "Drafts are kept in this session, but could not be saved on this device.",
  );
  await type("The storage is full");
  expect(phone.alert).toHaveBeenCalledOnce();

  phone.full = false;
  await type("There is room");
  await vi.waitFor(() => expect(phone.saved).toContain("There is room"));
  expect(phone.alert).toHaveBeenCalledOnce();

  phone.full = true;
  await type("Full again");
  await vi.waitFor(() => expect(phone.alert).toHaveBeenCalledTimes(2));

  phone.full = false;
  await type("Room again");
  // A file taken out of the draft saves at once, in place of the save that waits.
  phone.full = true;
  setComposerDraftText("environment:thread", "Full at once");
  await expect(flushComposerDrafts()).rejects.toThrow();
  await vi.waitFor(() => expect(phone.alert).toHaveBeenCalledTimes(3));
});
