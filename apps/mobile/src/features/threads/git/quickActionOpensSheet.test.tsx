// oxlint-disable t3code/no-mock-soup-in-tests -- the native views and the connection exist only in the app.
import type { VcsStatusResult } from "@t3tools/contracts/git";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

type Press = {
  label?: string;
  accessibilityLabel?: string;
  accessibilityState?: { checked?: boolean };
  onPress: () => void;
};
const state = vi.hoisted(() => ({
  rootPath: undefined as string | undefined,
  hasStatus: true,
  gitOperationLabel: null as string | null,
  result: null as object | null,
  pressed: [] as Press[],
  ran: [] as object[],
  opened: [] as string[],
}));
const status = {
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: false,
  refName: "feature",
  hasWorkingTreeChanges: true,
  workingTree: {
    get rootPath() {
      return state.rootPath;
    },
    files: ["app.ts", "private.ts"].map((path) => ({ path, insertions: 1, deletions: 0 })),
    insertions: 2,
    deletions: 0,
  },
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
} as unknown as VcsStatusResult;

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  View: ({ children }: { children: ReactNode }) => children,
  Pressable: (props: Press) => {
    state.pressed.push(props);
    return null;
  },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    goBack: () => {},
    navigate: (screen: string) => state.opened.push(screen),
  }),
}));
vi.mock("../../diffs/useDiffColorOverrides", () => ({ useDiffColorOverrides: () => null }));
vi.mock("../../../components/ui/SheetHeader", () => ({
  SheetHeader: ({ onCancel }: { readonly onCancel: () => void }) => {
    state.pressed.push({ label: "Cancel commit", onPress: onCancel });
    return null;
  },
}));
vi.mock("../../../components/ui/FitSheet", () => ({
  FitSheet: ({ header, children }: { header: ReactNode; children: ReactNode }) => (
    <>
      {header}
      {children}
    </>
  ),
}));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: () => null,
  AppTextInput: () => null,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: Press) => {
    state.pressed.push(props);
    return null;
  },
}));
vi.mock("../../../components/ui/Dialog", () => ({ alert: () => {} }));
vi.mock("../../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => () => {} }));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: state.hasStatus ? status : null,
    error: null,
    isPending: false,
    refresh: () => {},
  }),
}));
vi.mock("../../../state/entities", () => ({ useThreadShell: () => null }));
vi.mock("../../../state/pull-request-observations", () => ({
  useReconciledThreadPullRequests: () => [],
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../../state/use-remote-environment-registry", () => ({
  useRemoteEnvironmentRuntime: () => null,
}));
vi.mock("../../../state/use-thread-selection", () => ({
  useThreadSelection: () => ({ selectedThread: { environmentId: "environment" } }),
}));
vi.mock("../../../state/use-selected-thread-worktree", () => ({
  useSelectedThreadWorktree: () => ({ selectedThreadCwd: "/repo" }),
}));
vi.mock("../../../state/use-selected-thread-git-state", () => ({
  useSelectedThreadGitState: () => ({ gitOperationLabel: state.gitOperationLabel }),
}));
vi.mock("../../../state/use-selected-thread-git-actions", () => ({
  useSelectedThreadGitActions: () => ({
    canWriteSourceControl: true,
    canCreateFeatureBranch: true,
    onRunSelectedThreadGitAction: async ({ action, filePaths }: Record<string, unknown>) => {
      state.ran.push({ action, filePaths });
      return state.result;
    },
  }),
}));
vi.mock("../../../state/vcs", () => ({ vcsEnvironment: { status: () => null } }));

import type { AppBarMenu, AppBarMenuItem } from "../../../components/ui/AppBar.types";
import { useThreadGitMenuDefinition } from "../ThreadGitControls";
import { GitCommitSheet } from "./GitCommitSheet";

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.ran = [];
  state.opened = [];
  state.rootPath = undefined;
  state.hasStatus = true;
  state.gitOperationLabel = null;
});

async function show(element: ReactNode, use: () => void) {
  const root = createRoot(document.createElement("div"));
  state.pressed = [];
  act(() => root.render(element));
  await act(async () => use());
  act(() => root.unmount());
}

const sheet = () => (
  <GitCommitSheet route={{ params: { environmentId: "environment", threadId: "thread" } }} />
);

/** Commits from the sheet and returns whether the private file was ticked when it opened. */
const commitFromSheet = async (withPrivateFile: boolean) => {
  const root = createRoot(document.createElement("div"));
  state.pressed = [];
  act(() => root.render(sheet()));
  const last = (name: string) =>
    state.pressed.findLast((item) => (item.label ?? item.accessibilityLabel) === name)!;
  const wasTicked = last("private.ts").accessibilityState?.checked;
  if (wasTicked !== withPrivateFile) act(() => last("private.ts").onPress());
  await act(async () => last("Commit changes").onPress());
  act(() => root.unmount());
  return wasTicked;
};

function Menu({
  onMenu,
  draftCwd,
}: {
  readonly onMenu: (menu: AppBarMenu | null) => void;
  readonly draftCwd: string | undefined;
}) {
  onMenu(
    useThreadGitMenuDefinition({
      environmentId: "environment",
      threadId: "thread",
      currentBranch: "feature",
      ...(draftCwd === undefined
        ? {}
        : {
            hasThread: false,
            draftCwd,
            onOpenGitInspector: () => state.opened.push("needs a saved thread"),
          }),
      gitStatus: status,
      gitOperationLabel: null,
      onPull: async () => {},
      onRunAction: async ({ action, filePaths }) => {
        state.ran.push({ action, filePaths });
        return null;
      },
    }),
  );
  return null;
}
/** In the thread, or in a new thread's draft in `draftCwd`. */
const pressQuickAction = async (draftCwd?: string) => {
  let menu: AppBarMenu | null = null;
  await show(<Menu draftCwd={draftCwd} onMenu={(current) => (menu = current)} />, () => {
    const items = (menu as AppBarMenu | null)?.items as ReadonlyArray<AppBarMenuItem>;
    const item = items.find(({ id }) => id === "git-quick-action")!;
    expect(item.title).toBe("Commit, push & PR");
    if ("onPress" in item) item.onPress();
  });
};
const everything = { action: "commit_push_pr", filePaths: undefined };
const partial = { action: "commit", filePaths: ["app.ts"] };

it("commits and pushes at once when nothing was left out", async () => {
  await pressQuickAction();
  expect(state.ran).toEqual([everything]);
  expect(state.opened).toEqual([]);
});

const created = { branch: {}, commit: { status: "created" } };
const all = { action: "commit", filePaths: undefined };

it("keeps a file left out of a commit that worked, until the sheet commits it", async () => {
  state.result = created;
  await commitFromSheet(false);
  await pressQuickAction();
  await pressQuickAction();
  expect(state.opened).toEqual(["GitCommit", "GitCommit"]);
  expect(state.ran).toEqual([partial]);

  expect(await commitFromSheet(false)).toBe(false);
  expect(await commitFromSheet(true)).toBe(false);
  await pressQuickAction();
  expect(state.opened).toHaveLength(2);
  expect(state.ran).toEqual([partial, partial, all, everything]);
});

it("commits nothing from a draft in the folder while a file is left out", async () => {
  state.result = created;
  await commitFromSheet(false);
  await pressQuickAction("/repo");
  await pressQuickAction("/repo");
  expect(state.opened).toEqual(["needs a saved thread", "needs a saved thread"]);
  expect(state.ran).toEqual([partial]);

  await pressQuickAction("/other");
  expect(state.ran).toEqual([partial, everything]);
});

it("opens the commit sheet each time while a refused commit waits in it", async () => {
  state.result = null;
  await commitFromSheet(false);
  await pressQuickAction();
  await pressQuickAction();
  expect(state.opened).toEqual(["GitCommit", "GitCommit"]);
  expect(state.ran).toEqual([partial]);
});

const cancelSheet = () =>
  show(sheet(), () => state.pressed.findLast(({ label }) => label === "Cancel commit")!.onPress());

it("commits everything again after Cancel, but not while the commit it cancels still runs", async () => {
  state.result = created;
  await commitFromSheet(false);
  state.gitOperationLabel = "Committing…";
  await cancelSheet();
  state.gitOperationLabel = null;
  await pressQuickAction();
  expect(state.opened).toEqual(["GitCommit"]);
  expect(state.ran).toEqual([partial]);

  await cancelSheet();
  await pressQuickAction();
  expect(state.opened).toEqual(["GitCommit"]);
  expect(state.ran).toEqual([partial, everything]);
});

it("keeps a file left out in another project of the same repository", async () => {
  state.rootPath = "/repository";
  state.result = created;
  await commitFromSheet(false);
  await pressQuickAction("/repository/packages/site");
  expect(state.opened).toEqual(["needs a saved thread"]);
  expect(state.ran).toEqual([partial]);

  // The sheet can open before the status has named the repository.
  const root = createRoot(document.createElement("div"));
  state.hasStatus = false;
  act(() => root.render(sheet()));
  state.hasStatus = true;
  act(() => root.render(sheet()));
  const row = state.pressed.findLast((item) => item.accessibilityLabel === "private.ts");
  expect(row?.accessibilityState?.checked).toBe(false);
  act(() => root.unmount());
});
