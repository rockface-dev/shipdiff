// oxlint-disable t3code/no-mock-soup-in-tests -- the native views and the connection exist only in the app.
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const Children = vi.hoisted(
  () =>
    ({ children }: { children?: ReactNode }) =>
      children,
);
const nothing = vi.hoisted(() => () => null);
const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  deleteProject: vi.fn(),
  readElsewhere: vi.fn(),
  configs: new Map<string, object>(),
}));
const project = vi.hoisted(() => ({
  environmentId: "here",
  id: "project-a",
  title: "A",
  workspaceRoot: "/srv/person/a",
  scripts: [],
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, Pressable: Children, View: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ isFocused: () => false }) }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children, AppTextInput: nothing }));
vi.mock("../../components/ui/Button", () => ({ Button: nothing }));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: nothing }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn(), confirm: mocks.confirm }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: (props: { label: string; loading?: boolean; onPress: () => void }) => (
    <button type="button" data-loading={props.loading} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./components/SettingsSwitchRow", () => ({ SettingsSwitchRow: nothing }));
vi.mock("./ProjectRepositoriesSection", () => ({ ProjectRepositoriesSection: nothing }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => null,
}));
vi.mock("./settings-environment-filter", () => {
  const serverConfig = { environment: { capabilities: {} } };
  const targets = [{ environmentId: "here", label: "Here", serverConfig }];
  const filter = {
    availableTargets: targets,
    selectedTargets: targets,
    projectGroups: [{ key: "a", label: "A", members: [{ project }] }],
    selectedProjectKey: "a",
    selectProject: vi.fn(),
    getSelectedProjectKey: () => "a",
  };
  return { useSettingsEnvironmentFilter: () => filter };
});
vi.mock("./settings-navigation", () => ({ leaveSettingsPage: vi.fn() }));
vi.mock("../layout/workspace/workspace-selection-store", () => ({ workspaceHasColumns: vi.fn() }));
vi.mock("../layout/workspace/workspace-tab-navigation", () => ({ DEFAULT_SETTINGS_PAGE: "x" }));
vi.mock("../../state/projects", () => ({
  environmentProjects: {},
  projectEnvironment: { delete: mocks.deleteProject, threadsElsewhere: mocks.readElsewhere },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => command ?? vi.fn(),
}));
vi.mock("../../state/server", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const tasks = [{ threadId: "handed-over", projectId: "project-b", title: "Nightly report" }];
  return {
    environmentServerConfigsAtom: Atom.make(() => mocks.configs),
    serverEnvironment: { scheduledTasksLive: () => Atom.make(AsyncResult.success({ tasks })) },
  };
});
vi.mock("../../state/orchestration", () => ({ orchestrationEnvironment: {} }));
vi.mock("../../state/terminal", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const terminals = [{ threadId: "handed-over", label: "vite", hasRunningSubprocess: true }];
  return { terminalEnvironment: { metadata: () => Atom.make(AsyncResult.success(terminals)) } };
});
vi.mock("../../state/shell", async () => {
  const { make } = await import("effect/reactivity/Atom");
  const none = make(null);
  return { environmentShell: { stateValueAtom: () => none } };
});
vi.mock("../../state/threads", async () => {
  const { make } = await import("effect/reactivity/Atom");
  return { environmentThreadShells: { threadShellsAtom: make([]) } };
});
vi.mock("../../state/olderSettledShelf", () => ({ readUnloadedThreadCount: () => 0 }));
vi.mock("../../state/use-composer-drafts", async () => {
  const { make } = await import("effect/reactivity/Atom");
  return {
    composerDraftsAtom: make({}),
    waitForComposerDraftsLoaded: () => Promise.resolve(),
    findNewTaskDraftKeys: () => [],
  };
});
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(["here"]),
}));
vi.mock("@t3tools/client-runtime/state/shell", () => ({ shellSnapshotSequence: () => 7 }));

import { SettingsProjectOverviewRouteScreen } from "./SettingsProjectOverviewRouteScreen";

it("names the threads in other projects, once, and sends which ones it counted", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const B = ProjectId.make("project-b");
  const handedOver = ThreadId.make("handed-over");
  mocks.configs = new Map([
    [
      EnvironmentId.make("here"),
      {
        settings: DEFAULT_SERVER_SETTINGS,
        environment: { capabilities: { projectThreadsElsewhere: true } },
      },
    ],
  ]);
  const answer = Promise.withResolvers<object>();
  mocks.readElsewhere.mockReturnValue(answer.promise);
  mocks.deleteProject.mockResolvedValue({ _tag: "Success", value: {} });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<SettingsProjectOverviewRouteScreen />));
  const remove = [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Remove project",
  )!;

  expect(remove.dataset.loading).toBe("false");
  act(() => remove.click());
  expect(remove.dataset.loading).toBe("true");
  act(() => remove.click());
  const thread = { threadId: handedOver, projectId: B, projectTitle: "B" };
  await act(async () => answer.resolve({ _tag: "Success", value: { threads: [thread] } }));

  expect(mocks.readElsewhere).toHaveBeenCalledExactlyOnceWith({
    environmentId: "here",
    input: { projectId: "project-a" },
  });
  expect(mocks.confirm).toHaveBeenCalledOnce();
  const question = mocks.confirm.mock.calls[0]![0] as {
    message: string;
    onCancel: () => void;
    onConfirm: () => void;
  };
  expect(question.message.split("\n")).toContain(
    "Threads its agents started in other projects will be deleted too: 1 (B)",
  );
  expect(question.message.split("\n").slice(-2)).toEqual([
    "Still running in a terminal, will be stopped: vite",
    "Scheduled task that will be deleted: Nightly report",
  ]);

  act(() => question.onCancel());
  expect(remove.dataset.loading).toBe("false");
  await act(async () => remove.click());
  const askedAgain = mocks.confirm.mock.lastCall![0] as typeof question;
  await act(async () => askedAgain.onConfirm());
  expect(mocks.deleteProject.mock.calls[0]![0]).toMatchObject({
    input: { projectId: "project-a", expectedThreadIdsElsewhere: [handedOver] },
  });
  act(() => root.unmount());
});
