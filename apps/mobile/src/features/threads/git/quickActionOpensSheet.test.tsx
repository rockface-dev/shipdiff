// oxlint-disable t3code/no-mock-soup-in-tests -- the native views and the connection exist only in the app.
import type { VcsStatusResult } from "@t3tools/contracts/git";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

type Press = {
  label?: string;
  accessibilityLabel?: string;
  onPress: () => void;
};
const status = {
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: false,
  refName: "feature",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: ["app.ts", "private.ts"].map((path) => ({ path, insertions: 1, deletions: 0 })),
    insertions: 2,
    deletions: 0,
  },
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
} as unknown as VcsStatusResult;
const state = vi.hoisted(() => ({
  result: null as object | null,
  pressed: [] as Press[],
  ran: [] as object[],
  opened: [] as string[],
}));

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
vi.mock("../../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: { children: ReactNode }) => children,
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
  useEnvironmentQuery: () => ({ data: status, error: null, isPending: false, refresh: () => {} }),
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
  useSelectedThreadGitState: () => ({ gitOperationLabel: null }),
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
});

async function show(element: ReactNode, use: () => void) {
  const root = createRoot(document.createElement("div"));
  state.pressed = [];
  act(() => root.render(element));
  await act(async () => use());
  act(() => root.unmount());
}

const commitWithoutPrivateFile = async () => {
  const root = createRoot(document.createElement("div"));
  state.pressed = [];
  act(() =>
    root.render(
      <GitCommitSheet route={{ params: { environmentId: "environment", threadId: "thread" } }} />,
    ),
  );
  const last = (name: string) =>
    state.pressed.findLast((item) => (item.label ?? item.accessibilityLabel) === name)!;
  // A choice kept from the commit before stands already.
  act(() => last("private.ts").onPress());
  await act(async () => last("Commit changes").onPress());
  act(() => root.unmount());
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

it("opens the commit sheet once after a commit that left a file out", async () => {
  state.result = { commit: { status: "created" } };
  await commitWithoutPrivateFile();
  await pressQuickAction();
  expect(state.opened).toEqual(["GitCommit"]);
  expect(state.ran).toEqual([partial]);

  await pressQuickAction();
  expect(state.ran).toEqual([partial, everything]);
});

it("commits nothing from a draft in the folder until a thread has asked", async () => {
  state.result = { commit: { status: "created" } };
  await commitWithoutPrivateFile();
  await pressQuickAction("/repo");
  await pressQuickAction("/repo");
  expect(state.opened).toEqual(["needs a saved thread", "needs a saved thread"]);
  expect(state.ran).toEqual([partial]);

  await pressQuickAction("/other");
  expect(state.ran).toEqual([partial, everything]);

  await pressQuickAction();
  expect(state.opened.at(-1)).toBe("GitCommit");
  await pressQuickAction("/repo");
  expect(state.ran).toEqual([partial, everything, everything]);
});

it("opens the commit sheet each time while a refused commit waits in it", async () => {
  state.result = null;
  await commitWithoutPrivateFile();
  await pressQuickAction();
  await pressQuickAction();
  expect(state.opened).toEqual(["GitCommit", "GitCommit"]);
  expect(state.ran).toEqual([partial]);
});
