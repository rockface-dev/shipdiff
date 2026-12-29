import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { buildFileDiffEntries } from "~/lib/diffRendering";
import { AnnotatableCodeView } from "./AnnotatableCodeView";
import { DiffCommentWithoutRow } from "./keptDiffComment";

const box = page.getByRole("textbox", { name: /^Comment on lines/ });

function thread(name: string) {
  return {
    ref: { environmentId: EnvironmentId.make("environment"), threadId: ThreadId.make(name) },
    scopeKey: `environment:${name}:unstaged`,
  };
}

function patch(name: string, body: string) {
  return `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n${body}\n`;
}

const original = patch("app.ts", "@@ -1,2 +1,3 @@\n first\n+added line\n last");

/** The view of one thread's diff, as the panel mounts it: by thread, and anew each time it opens. */
function view({ ref, scopeKey }: ReturnType<typeof thread>, diff: string) {
  const files = buildFileDiffEntries(parsePatchFiles(diff)[0]!.files).map((entry) => ({
    ...entry,
    fileKey: entry.fileDiff.name,
    filePath: entry.fileDiff.name,
    collapsed: false,
  }));
  return (
    <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
      <AnnotatableCodeView
        key={scopeKey}
        codeViewKey={scopeKey}
        className="h-full min-h-0 overflow-auto"
        files={files}
        pendingFiles={[]}
        sectionId="unstaged"
        sectionTitle="Uncommitted"
        composerDraftTarget={ref}
        options={{ theme: "pierre-dark", diffStyle: "unified" }}
        renderHeaderFilenameSuffix={() => null}
        renderHeaderPrefix={() => null}
        onFileCollapsedChange={() => {}}
      />
    </div>
  );
}

async function typeAtAddedLine(text: string) {
  await userEvent.hover(page.getByText("added line", { exact: true }));
  const plus = await vi.waitFor(() => {
    const button = document
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLButtonElement>("[data-utility-button]");
    if (!button) throw new Error("No + at the line");
    return button;
  });
  await userEvent.click(plus);
  await userEvent.fill(box, text);
}

const row = () => box.element().closest("[slot]")?.getAttribute("slot");
const comments = (ref: ReturnType<typeof thread>["ref"]) =>
  useComposerDraftStore.getState().getComposerDraft(ref)?.reviewComments ?? [];

it("opens a half-written comment again in its own thread, and not once it was cancelled", async () => {
  const [one, two] = [thread("one"), thread("two")];
  await using screen = await render(view(one, original));
  await typeAtAddedLine("Half a thought");
  const before = row();
  expect(before).toBeTruthy();

  await screen.rerender(view(two, original));
  await expect.element(page.getByText("added line", { exact: true })).toBeVisible();
  await expect.element(box).not.toBeInTheDocument();
  await typeAtAddedLine("Another thread's");

  // The agent put a line above the commented one meanwhile.
  const moved = patch("app.ts", "@@ -1,2 +1,4 @@\n first\n+above\n+added line\n last");
  await screen.rerender(view(one, moved));
  await expect.element(box).toHaveValue("Half a thought");
  expect(row()).toBe(before?.replace("2", "3"));
  // The message field may be in use by the time a diff has loaded.
  await expect.element(box).not.toHaveFocus();

  await userEvent.click(page.getByRole("button", { name: "Cancel" }));
  await screen.rerender(view(two, original));
  await expect.element(box).toHaveValue("Another thread's");
  await userEvent.click(page.getByRole("button", { name: "Comment", exact: true }));
  expect(comments(two.ref)).toEqual([expect.objectContaining({ text: "Another thread's" })]);

  for (const each of [one, two]) {
    await screen.rerender(view(each, original));
    await expect.element(page.getByText("added line", { exact: true })).toBeVisible();
    await expect.element(box).not.toBeInTheDocument();
  }
});

it.each([
  ["its file", patch("other.ts", "@@ -1 +1,2 @@\n first\n+unrelated")],
  ["its line", patch("app.ts", "@@ -40 +40,2 @@\n far below\n+unrelated")],
  ["the code of its line", patch("app.ts", "@@ -1,2 +1,3 @@\n first\n+rewritten\n last")],
  ["every change", null],
])("shows a half-written comment above the diff when %s is gone", async (what, diff) => {
  const gone = thread(`gone: ${what}`);
  await using screen = await render(view(gone, original));
  await typeAtAddedLine("Half a thought");
  await screen.rerender(
    diff === null ? (
      <DiffCommentWithoutRow scopeKey={gone.scopeKey} composerDraftTarget={gone.ref} />
    ) : (
      view(gone, diff)
    ),
  );
  await expect.element(box).toHaveValue("Half a thought");
  await expect.element(page.getByText("app.ts +2", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/\+added line/)).toBeVisible();

  // Closed and opened: still there. When the line is back, so is the box at it.
  await screen.rerender(null);
  await screen.rerender(view(gone, original));
  await expect.element(box).toHaveValue("Half a thought");
  expect(row()).toBeTruthy();

  await screen.rerender(view(gone, patch("other.ts", "@@ -1 +1,2 @@\n first\n+unrelated")));
  await act(() => (box.element() as HTMLElement).focus());
  await userEvent.keyboard(", finished");
  await userEvent.click(page.getByRole("button", { name: "Comment", exact: true }));
  await expect.element(box).not.toBeInTheDocument();
  expect(comments(gone.ref)).toEqual([
    expect.objectContaining({
      filePath: "app.ts",
      text: "Half a thought, finished",
      diff: expect.stringContaining("+added line"),
    }),
  ]);
});

it("does not open a blank comment again when nothing is changed any more", async () => {
  const blank = thread("blank");
  await using screen = await render(view(blank, original));
  await typeAtAddedLine("  ");
  await screen.rerender(
    <>
      <p>No changes</p>
      <DiffCommentWithoutRow scopeKey={blank.scopeKey} composerDraftTarget={blank.ref} />
    </>,
  );
  await expect.element(page.getByText("No changes")).toBeVisible();
  await expect.element(box).not.toBeInTheDocument();
});

it("leaves the focus where the person types when the line goes and comes back", async () => {
  const typing = thread("typing");
  const beside = (diff: string) => (
    <>
      <input aria-label="Message" />
      {view(typing, diff)}
    </>
  );
  const elsewhere = patch("other.ts", "@@ -1 +1,2 @@\n first\n+unrelated");
  await using screen = await render(beside(original));
  await typeAtAddedLine("Half a thought");
  await screen.rerender(beside(elsewhere));
  await expect.element(page.getByText("app.ts +2", { exact: true })).toBeVisible();
  await expect.element(box).toHaveFocus();

  const message = page.getByRole("textbox", { name: "Message" });
  await userEvent.click(message);
  await screen.rerender(beside(original));
  await expect.element(page.getByText("app.ts +2", { exact: true })).not.toBeInTheDocument();
  await expect.element(box).toHaveValue("Half a thought");
  await expect.element(message).toHaveFocus();
});
