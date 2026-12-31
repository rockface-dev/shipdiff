// oxlint-disable t3code/no-mock-soup-in-tests -- the folder's state and the Git action come only from a server.
// The first button of the Git row, after files were left out of a commit or a message was typed.
import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  sent: [] as object[],
  commit: "created" as "created" | "skipped_no_changes" | "refused",
}));

vi.mock(import("~/state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const config = Atom.make({ environment: { capabilities: {} }, settings: {} });
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => config) as never },
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
  readEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
}));
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const status = Atom.make(
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "feature",
      hasWorkingTreeChanges: true,
      workingTree: {
        rootPath: "/work",
        files: ["app.txt", "private.txt"].map((path) => ({ path, insertions: 1, deletions: 0 })),
        insertions: 2,
        deletions: 0,
      },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  return {
    ...actual,
    vcsEnvironment: { ...actual.vcsEnvironment, status: (() => status) as never },
    vcsActionManager: {
      ...actual.vcsActionManager,
      runStackedAction: () => ({
        label: "commit",
        run: (_registry, { action, commitMessage, filePaths }) =>
          Effect.suspend(() => {
            state.sent.push({
              action,
              ...(commitMessage === undefined ? {} : { commitMessage }),
              ...(filePaths === undefined ? {} : { filePaths }),
            });
            return state.commit === "refused"
              ? Effect.fail("Rejected by hook")
              : Effect.succeed({
                  action,
                  branch: { status: "skipped_not_requested" },
                  commit: { status: state.commit },
                  push: { status: "skipped_not_requested" },
                  pr: { status: "skipped_not_requested" },
                  toast: { title: "Committed", cta: { kind: "none" } },
                } as const);
          }),
      }),
    },
  };
});

import { render } from "../../test/render";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { GitActionsControl } from "./GitActionsControl";

const message = page.getByPlaceholder("Leave empty to auto-generate");
const quickAction = page.getByRole("button", { name: "Commit, push & PR", exact: true });
const pressQuickAction = async () => {
  // The row shows what the last action did for a few seconds first.
  await expect.element(quickAction, { timeout: 12_000 }).toBeEnabled();
  await quickAction.click();
};
const leaveOutPrivateFile = async () => {
  await page.getByRole("button", { name: "Git action options" }).click();
  await page.getByRole("menuitem", { name: "Commit", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include private.txt" }).click();
};
const showFolder = (folder: string, commit: typeof state.commit = "created") => {
  state.sent = [];
  state.commit = commit;
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <GitActionsControl
        target={{ key: folder, cwd: folder, name: "repo" }}
        threadRef={{
          environmentId: EnvironmentId.make("environment"),
          threadId: ThreadId.make("thread"),
        }}
      />
    </RegistryContext.Provider>,
  );
};

it("opens the window with the files left out before Esc, and commits nothing", async () => {
  await using _screen = await showFolder("/work/esc");
  await leaveOutPrivateFile();
  await message.fill("Explain the change");
  await userEvent.keyboard("{Escape}");
  await expect.element(message).not.toBeInTheDocument();

  await pressQuickAction();
  await expect.element(message).toHaveValue("Explain the change");
  await expect.element(page.getByText("Excluded", { exact: true })).toBeInTheDocument();
  expect(state.sent).toEqual([]);

  // Cancel throws the choice away, and the button does what it says again.
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();
  await pressQuickAction();
  await vi.waitFor(() => expect(state.sent).toEqual([{ action: "commit_push_pr" }]));
});

it.each(["refused", "skipped_no_changes"] as const)(
  "opens the window after a commit that left a file out and ended %s",
  async (commit) => {
    await using _screen = await showFolder(`/work/${commit}`, commit);
    await leaveOutPrivateFile();
    await message.fill("Explain the change");
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    const submitted = {
      action: "commit",
      commitMessage: "Explain the change",
      filePaths: ["app.txt"],
    };
    await vi.waitFor(() => expect(state.sent).toEqual([submitted]));

    await pressQuickAction();
    await expect.element(message).toHaveValue("Explain the change");
    await expect.element(page.getByText("Excluded", { exact: true })).toBeInTheDocument();
    expect(state.sent).toEqual([submitted]);
  },
);

it("opens the window once more after a commit that left a file out", async () => {
  await using _screen = await showFolder("/work/partial");
  await leaveOutPrivateFile();
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  const partial = { action: "commit", filePaths: ["app.txt"] };
  await vi.waitFor(() => expect(state.sent).toEqual([partial]));

  await pressQuickAction();
  await expect.element(message).toHaveValue("");
  expect(state.sent).toEqual([partial]);
});
