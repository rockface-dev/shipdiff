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
  change: (_files: readonly string[]) => {},
  switchTo: (_refName: string) => {},
  onStart: () => {},
}));

vi.mock(import("~/state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const config = Atom.make({ environment: { capabilities: {} }, settings: {} });
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => config) as never },
  };
});
// The row shows what the last action did for ten seconds before the button can be pressed again.
vi.mock(import("./GitActionsControl.logic"), async (importOriginal) => ({
  ...(await importOriginal()),
  GIT_ACTION_SUCCESS_VISIBLE_MS: 100 as never,
}));
vi.mock(import("~/state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
  readEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
}));
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const statusOn = (cwd: string, refName: string, files: readonly string[]) =>
    AsyncResult.success({
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName,
      hasWorkingTreeChanges: true,
      workingTree: {
        rootPath: cwd.replace(/\/packages\/.*/, ""),
        files: files.map((path) => ({ path, insertions: 1, deletions: 0 })),
        insertions: 2,
        deletions: 0,
      },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    });
  const branch = Atom.make("feature").pipe(Atom.keepAlive);
  const files = Atom.make<readonly string[]>([]).pipe(Atom.keepAlive);
  const status = Atom.family((cwd: string) =>
    Atom.make((get) => statusOn(cwd, get(branch), get(files))),
  );
  state.switchTo = (refName) => appAtomRegistry.set(branch, refName);
  state.change = (paths) => appAtomRegistry.set(files, paths);
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: (({ input }: { input: { cwd: string } }) => status(input.cwd)) as never,
    },
    vcsActionManager: {
      ...actual.vcsActionManager,
      runStackedAction: () => ({
        label: "commit",
        run: (_registry, { action, commitMessage, featureBranch, filePaths }) =>
          Effect.suspend(() => {
            state.onStart();
            state.sent.push({
              action,
              ...(commitMessage === undefined ? {} : { commitMessage }),
              ...(filePaths === undefined ? {} : { filePaths }),
            });
            return state.commit === "refused"
              ? Effect.fail("Rejected by hook")
              : Effect.succeed({
                  action,
                  branch: featureBranch
                    ? { status: "created", name: "new" }
                    : { status: "skipped_not_requested" },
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
import { KeptCommits } from "./keptCommits";

const message = page.getByPlaceholder("Leave empty to auto-generate");
const quickAction = page.getByRole("button", { name: "Commit, push & PR", exact: true });
const pressQuickAction = async () => {
  await expect.element(quickAction).toBeEnabled();
  await quickAction.click();
};
const leaveOutPrivateFile = async (path = "private.txt") => {
  await page.getByRole("button", { name: "Git action options" }).click();
  await page.getByRole("menuitem", { name: "Commit", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: `Include ${path}` }).click();
};
const excluded = page.getByText("Excluded", { exact: true });
const pressEscape = async () => {
  await userEvent.keyboard("{Escape}");
  await expect.element(message).not.toBeInTheDocument();
};
/** The control as a page that has just loaded has it: nothing left in its memory. */
let loads = 0;
const reloadControl = async (): Promise<typeof GitActionsControl> =>
  (await import(/* @vite-ignore */ `./GitActionsControl.tsx?load=${++loads}`)).GitActionsControl;
const showFolder = (
  folder: string,
  commit: typeof state.commit = "created",
  Control = GitActionsControl,
) => {
  state.sent = [];
  state.commit = commit;
  state.switchTo("feature");
  state.change(["app.txt", "private.txt"]);
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <Control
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
  await pressEscape();

  await pressQuickAction();
  await expect.element(message).toHaveValue("Explain the change");
  await expect.element(excluded).toBeInTheDocument();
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
    await expect.element(excluded).toBeInTheDocument();
    expect(state.sent).toEqual([submitted]);
  },
);

const partial = { action: "commit", filePaths: ["app.txt"] };

it("keeps a file left out of a commit that worked, until the window commits it", async () => {
  await using _screen = await showFolder("/work/partial");
  await leaveOutPrivateFile();
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await vi.waitFor(() => expect(state.sent).toEqual([partial]));

  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  await expect.element(message).toHaveValue("");
  await pressEscape();
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  expect(state.sent).toEqual([partial]);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include private.txt" }).click();
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await pressQuickAction();
  await vi.waitFor(() =>
    expect(state.sent).toEqual([partial, { action: "commit" }, { action: "commit_push_pr" }]),
  );
});

it("keeps it left out on the branch that the commit made", async () => {
  await using _screen = await showFolder("/work/new-branch");
  await leaveOutPrivateFile();
  await page.getByRole("button", { name: "Commit on new branch", exact: true }).click();
  await vi.waitFor(() => expect(state.sent).toEqual([partial]));

  // The folder's state can say so only after the window is open.
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  state.switchTo("new");
  await expect.element(page.getByText("new", { exact: true })).toBeInTheDocument();
  expect(excluded.query()).not.toBeNull();
  await pressEscape();
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  expect(state.sent).toEqual([partial]);
});

it("keeps it left out when the branch changes while the window is open", async () => {
  await using _screen = await showFolder("/work/switched-open");
  await leaveOutPrivateFile();
  await expect.element(excluded).toBeInTheDocument();

  state.switchTo("other");
  await expect.element(page.getByText("other", { exact: true })).toBeInTheDocument();
  expect(excluded.query()).not.toBeNull();
  await pressEscape();
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  expect(state.sent).toEqual([]);
});

it("does not commit a file left out that is back before the window lists it", async () => {
  await using _screen = await showFolder("/work/stashed");
  await leaveOutPrivateFile();
  // Every file the window lists is ticked then.
  state.change(["app.txt"]);
  await expect.element(excluded).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await vi.waitFor(() => expect(state.sent).toEqual([partial]));

  state.change(["app.txt", "private.txt"]);
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  expect(state.sent).toEqual([partial]);
});

it("keeps a file left out when Git lists only its folder", async () => {
  await using _screen = await showFolder("/work/folder-row");
  state.change(["app.txt", "config/private.txt"]);
  await leaveOutPrivateFile("config/private.txt");
  state.change(["app.txt", "config/"]);
  await expect
    .element(page.getByRole("checkbox", { name: "Include config/", exact: true }))
    .not.toBeChecked();
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await vi.waitFor(() => expect(state.sent).toEqual([partial]));
});

it("keeps it left out in another project of the same repository", async () => {
  {
    await using _screen = await showFolder("/work/shared");
    await leaveOutPrivateFile();
    await pressEscape();
  }
  await using _screen = await showFolder("/work/shared/packages/site");
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  expect(state.sent).toEqual([]);
});

it("keeps it left out, and shows so, on a branch switched to since", async () => {
  await using _screen = await showFolder("/work/switched");
  await leaveOutPrivateFile();
  await pressEscape();

  state.switchTo("other");
  await pressQuickAction();
  await expect.element(page.getByText("other", { exact: true })).toBeInTheDocument();
  await expect.element(excluded).toBeInTheDocument();
  await pressEscape();
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  expect(state.sent).toEqual([]);
});

it("keeps it left out after the page is reloaded", async () => {
  const folder = "/work/reloaded";
  {
    await using _screen = await showFolder(folder);
    await leaveOutPrivateFile();
    await message.fill("Explain the change");
    await pressEscape();
  }

  await using _screen = await showFolder(folder, "created", await reloadControl());
  await pressQuickAction();
  await expect.element(excluded).toBeInTheDocument();
  await expect.element(message).toHaveValue("Explain the change");
  expect(state.sent).toEqual([]);

  // Cancel ends it for the next load too.
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();
  expect(new KeptCommits().has(JSON.stringify(["environment", folder]))).toBe(false);
});

it("has stored the files left out before the commit starts", async () => {
  const folder = "/work/slow-hook";
  await using _screen = await showFolder(folder);
  await leaveOutPrivateFile();
  let stored: ReadonlySet<string> | undefined;
  state.onStart = () => {
    stored = new KeptCommits().get(JSON.stringify(["environment", folder]))?.excludedFiles;
  };
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await vi.waitFor(() => expect(state.sent).toEqual([partial]));
  expect(stored).toEqual(new Set(["private.txt"]));
});
