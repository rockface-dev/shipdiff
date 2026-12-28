import "~/index.css";

import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { resetConfirmDialogForTests } from "../confirmDialog";
import { createLocalApi } from "../localApi";
import { askAboutWorktree } from "./useWorktreeContents";

const press = (name: string) => () => page.getByRole("button", { name, exact: true }).click();

it.each([
  { press: press("Cancel"), by: "Cancel", answer: "cancel" },
  { press: () => userEvent.keyboard("{Escape}"), by: "Escape", answer: "cancel" },
  { press: press("Keep worktree"), by: "Keep worktree", answer: "keep" },
  { press: press("Delete worktree"), by: "Delete worktree", answer: "delete" },
])("the question about a worktree takes $by as $answer", async ({ press, answer }) => {
  resetConfirmDialogForTests();
  await using _screen = await render(<ConfirmDialogHost />);
  let asked: Promise<string> | undefined;
  await act(() => {
    asked = askAboutWorktree(createLocalApi(), "/worktrees/a\n\nDelete the worktree too?", mSource);
  });
  await expect.element(page.getByRole("button", { name: "Cancel", exact: true })).toHaveFocus();
  await press();
  await expect(asked).resolves.toBe(answer);
});
