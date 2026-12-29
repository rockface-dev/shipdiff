import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES } from "@t3tools/client-runtime/text-paste";
import { AssetAttachmentNotFoundError, type AssetCreateUrlInput } from "@t3tools/contracts/assets";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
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
import { discardComposerDraftContent } from "./discardComposerDraft";
import { readVoiceRecording, saveVoiceRecording } from "./voiceRecordingStore";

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

interface Opened {
  readonly path: string;
  readonly thread: ReturnType<typeof scopeThreadRef>;
  readonly answer: ReturnType<typeof page.getByText>;
  readonly text: string;
  readonly file: () =>
    | ReturnType<
        typeof useComposerDraftStore.getState
      >["draftsByThreadKey"][string]["files"][number]
    | undefined;
}

it("uploads an unsent pasted text again after a reload when the server has deleted its copy", async () => {
  const threads = [threadWithHistory("paste-first", 1), threadWithHistory("paste-second", 1)];
  const [first, second] = threads.map(({ id }) => ({
    path: `/${ENVIRONMENT_ID}/${id}`,
    thread: scopeThreadRef(ENVIRONMENT_ID, id),
    answer: page.getByText(`Answer 0 for ${id}.`),
    // Both are named pasted-text.txt and have the same size.
    text: id.at(-1)!.repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES),
    file: () =>
      useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, id))
        ?.files[0],
  })) as [Opened, Opened];
  using _environment = installFakeEnvironment(threads, { acceptCommands: true });
  const uploaded: File[] = [];
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({
      attachmentId: `upload-${uploaded.length + 1}`,
      relativeUrl: "/upload",
      expiresAt: 0,
    }),
  );
  using _status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
    body,
  ) {
    uploaded.push(body as File);
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });

  for (const { path, answer, text, file } of [first, second]) {
    await using _app = await openApp(path);
    await expect.element(answer).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await vi.waitFor(() => expect(file()?.uploadedAttachmentId).toBeDefined());
  }
  expect([first.file()?.name, second.file()?.name]).toEqual(["pasted-text.txt", "pasted-text.txt"]);

  // A new page knows only what the browser stored, and a day later the server's copies are gone.
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  expect(first.file()?.file).toBeNull();
  using _swept = answerRpc(WS_METHODS.assetsCreateUrl, ({ resource }: AssetCreateUrlInput) =>
    resource._tag === "attachment" && ["upload-1", "upload-2"].includes(resource.attachmentId)
      ? Effect.fail(new AssetAttachmentNotFoundError({ resource }))
      : Effect.succeed({ relativeUrl: "/upload", expiresAt: 0 }),
  );

  await using _app = await openApp(first.path);
  await expect.element(first.answer).toBeVisible();
  await vi.waitFor(() => expect(uploaded).toHaveLength(3));
  expect((await uploaded[2]!.text()) === first.text).toBe(true);
  await vi.waitFor(() => expect(first.file()?.uploadedAttachmentId).toBe("upload-3"));

  const sent = first.file()!;
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map(({ type }) => type)).toContain("message.dispatch"),
  );
  // A save long after the send clears what nothing names, and keeps the other draft's text.
  const saveMuchLater = () => {
    using _clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2099-01-01T00:00:00.000Z"));
    saveVoiceRecording(new File(["x"], "recording-later.wav"));
  };
  await vi.waitFor(async () => {
    saveMuchLater();
    expect(await readVoiceRecording(sent)).toBeNull();
  });
  const kept = second.file()!;
  expect(await (await readVoiceRecording(kept))?.text()).toBe(second.text);

  // Its draft is discarded while a stashed prompt still names the text.
  usePromptStashStore.getState().stashEntry({
    id: "stash-paste",
    createdAt: "2026-12-19T00:00:00.000Z",
    prompt: "",
    attachments: [],
    droppedImageNames: [],
    files: [
      {
        id: kept.id,
        name: kept.name,
        mimeType: kept.mimeType,
        sizeBytes: kept.sizeBytes,
        attachmentId: kept.uploadedAttachmentId!,
        environmentId: ENVIRONMENT_ID,
        source: kept.source,
      },
    ],
  });
  using _stash = {
    [Symbol.dispose]: () => void usePromptStashStore.getState().takeEntry("stash-paste"),
  };
  const stale = new File(["x"], "recording-stale.wav");
  saveVoiceRecording(stale);
  discardComposerDraftContent(second.thread);
  window.dispatchEvent(new Event("beforeunload"));
  expect(second.file()).toBeUndefined();
  await vi.waitFor(async () => {
    saveMuchLater();
    expect(await readVoiceRecording({ name: stale.name, sizeBytes: stale.size })).toBeNull();
  });
  expect(await (await readVoiceRecording(kept))?.text()).toBe(second.text);
});
