import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it.each(["copy", "cut"] as const)(
  "a text around a file comes back whole after %s",
  async (take) => {
    await page.viewport(1400, 900);
    const thread = threadWithHistory(`file-words-${take}`, 1);
    using _environment = installFakeEnvironment([thread]);
    const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    const store = useComposerDraftStore.getState();
    const file = new File(["some notes"], "notes.txt", { type: "text/plain" });
    store.addFiles(ref, [
      {
        type: "file",
        id: "notes",
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
      },
    ]);
    const chip = formatInlineContextReference({
      kind: "file",
      contextId: toKindScopedComposerContextId("file", "notes"),
      label: file.name,
    });
    store.setPrompt(ref, `alpha ${chip} omega`);
    const draft = () => useComposerDraftStore.getState().getComposerDraft(ref);

    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await expect.poll(() => editor.element().textContent).toMatch(/alpha.*notes\.txt.*omega/);
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    const clipboardData = new DataTransfer();
    const clipboard = (type: string) =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }),
        );
    clipboard(take);
    expect(clipboardData.getData("text/plain")).toBe(`alpha ${chip} omega`);
    if (take === "copy") await userEvent.keyboard("{Delete}");
    await vi.waitFor(() => expect(draft()?.prompt ?? "").toBe(""));

    clipboard("paste");
    await vi.waitFor(() => expect(draft()?.files).toHaveLength(1));
    await expect.poll(() => editor.element().textContent).toContain("omega");
    await expect.poll(() => draft()?.prompt).toMatch(/^alpha \[notes\.txt\]\([^)]+\) omega$/);
    expect(await draft()?.files[0]?.file?.text()).toBe("some notes");
  },
);
