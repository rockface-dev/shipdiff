// oxlint-disable t3code/no-mock-soup-in-tests -- the native views and the connection exist only in the app.
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import type { ComponentType, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import type { ModelOption } from "../../lib/modelOptions";
import type { ScheduledTaskEditor } from "./scheduled-task-editor-state";

type MenuProps = {
  readonly accessibilityLabel?: string;
  readonly onPressAction: (event: { nativeEvent: { event: string } }) => void;
};
const { Children, nothing, state } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  nothing: () => null,
  state: {
    config: null as unknown as ServerConfig,
    editor: null as ScheduledTaskEditor | null,
    models: new Map<string, () => void>(),
    menus: [] as MenuProps[],
  },
}));
// The app never renders on a server, so its stores name no value for that.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
// The sheet itself is the real one. What it shows is replaced by what a tap on it calls.
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: Children,
  ScrollView: Children,
  Pressable: Children,
}));
vi.mock("react-native-reanimated", () => {
  const transition = { duration: () => transition };
  return {
    default: { View: Children },
    FadeIn: transition,
    FadeOut: transition,
    LinearTransition: transition,
    useReducedMotion: () => true,
  };
});
vi.mock("@legendapp/list/reanimated", () => ({
  AnimatedLegendList: (props: {
    data: ReadonlyArray<{ key: string }>;
    renderItem: (row: { item: object }) => ReactNode;
  }) => props.data.map((item) => <div key={item.key}>{props.renderItem({ item })}</div>),
}));
vi.mock("../../native/createV5StackNavigator", () => ({
  createV5StackNavigator: () => ({
    Navigator: Children,
    Screen: ({ component: Screen }: { component: ComponentType }) => <Screen />,
  }),
}));
vi.mock("../threads/ThreadSettingsRows", () => ({
  ModelRow: (props: { option: ModelOption; onPress: () => void }) => {
    state.models.set(props.option.selection.instanceId, props.onPress);
    return null;
  },
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: MenuProps) => {
    state.menus.push(props);
    return null;
  },
}));
vi.mock("./scheduled-task-editor", () => ({
  useScheduledTaskEditor: () => ({
    editor: state.editor,
    setEditor: (update: (current: ScheduledTaskEditor | null) => ScheduledTaskEditor | null) => {
      state.editor = update(state.editor);
    },
  }),
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => state.config,
  useProjects: () => [{ environmentId: "environment", id: "project" }],
}));
vi.mock("../../state/server", () => ({
  environmentServerConfigsAtom: Atom.make(() => new Map([["environment", state.config]])),
  serverEnvironment: {},
}));
vi.mock("../../state/preferences", async () => {
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  return { mobilePreferencesAtom: Atom.make(AsyncResult.success({})) };
});
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../connection/catalog", () => ({ environmentCatalog: { stateAtom: nothing } }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: vi.fn() }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn() }));
vi.mock("uniwind", () => ({ withUniwind: () => nothing }));
vi.mock("../layout/nested-stacks", () => ({ useSheetStackOptions: () => ({}) }));
vi.mock("../../lib/appState", () => ({ useReduceMotionEnabled: () => true }));
vi.mock("../../components/ui/useBarInset", () => ({
  useBarOverlap: () => 0,
  useSearchToolbarInset: () => 0,
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: Children }));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: nothing }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: nothing }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: nothing }));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: nothing,
  ProviderInstanceIcon: nothing,
}));
vi.mock("../threads/ChatGptSharingStatus", () => ({ ChatGptSharingStatus: nothing }));
// Loaded with the sheet or the screen's file, not used here.
vi.mock("@legendapp/list/react-native", () => ({}));
vi.mock("../../native/NativeScrollViewMarker", () => ({}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/RadioIndicator", () => ({}));
vi.mock("../../components/ui/SelectionRow", () => ({}));
vi.mock("../../components/ui/ThemedSwitch", () => ({}));
vi.mock("../../lib/mobileTheme", () => ({}));
vi.mock("../../state/queries", () => ({}));
vi.mock("../../state/provider-workspace-snapshot-refresh", () => ({}));
vi.mock("../../state/queued-run-edit", () => ({}));
vi.mock("../../state/thread-access-mode", () => ({}));
vi.mock("../../state/thread-model-selection", () => ({}));
vi.mock("../../state/thread-provider-switching", () => ({}));
vi.mock("../../state/use-composer-drafts", () => ({}));
vi.mock("../../state/use-model-option-memory", () => ({}));
vi.mock("../../state/use-selected-thread-worktree", () => ({}));
vi.mock("../../state/use-thread-detail", () => ({}));
vi.mock("../../state/use-thread-selection", () => ({}));
vi.mock("../threads/new-task-flow-provider", () => ({}));
vi.mock("../threads/NewTaskContextPickerScreens", () => ({}));
vi.mock("./useSettingsWriter", () => ({}));
vi.mock("./components/SettingsScreen", () => ({}));
vi.mock("./components/SettingsSelectRow", () => ({}));

import { scheduledTaskAccess } from "@t3tools/client-runtime/scheduled-task-access";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { ScheduledTaskModelPickerRouteScreen } from "./ScheduledTaskPickerScreens";
import { scheduledTaskAsks } from "./ScheduledTaskPermission";
import { createDraft } from "./scheduledTaskDraft";

const project = { id: ProjectId.make("project") };
const provider = (id: string, supportedRuntimeModes?: ReadonlyArray<RuntimeMode>) => ({
  instanceId: id,
  driver: id,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: [{ slug: `${id}-model`, name: id, isCustom: false, capabilities: null }],
  ...(supportedRuntimeModes && { supportedRuntimeModes }),
});
const selection = (id: string) => ({
  instanceId: ProviderInstanceId.make(id),
  model: `${id}-model`,
});

const ids = ["codex", "cursor", "pi"];

function open(defaultRuntimeMode: RuntimeMode) {
  state.config = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      defaultRuntimeMode,
      // Favorites stand together, so every model is one tap away.
      favorites: ids.map((id) => ({ provider: id, model: `${id}-model` })),
      providerInstances: Object.fromEntries(ids.map((id) => [id, { driver: id, enabled: true }])),
    },
    providers: [
      provider("codex"),
      provider("cursor", ["auto-accept-edits", "auto"]),
      provider("pi", ["approval-required", "full-access"]),
    ],
    environment: { capabilities: {} },
  } as unknown as ServerConfig;
  state.editor = {
    environmentId: EnvironmentId.make("environment"),
    environmentLabel: "Environment",
    draft: createDraft(project.id, selection("codex")),
  };
}
function render(screen: ReactNode = <ScheduledTaskModelPickerRouteScreen />) {
  state.models.clear();
  state.menus = [];
  renderToStaticMarkup(screen);
}
const choose = (id: string) => {
  render();
  state.models.get(id)!();
  expect(state.editor?.draft.modelSelection?.instanceId).toBe(id);
};
const pick = (mode: RuntimeMode) => {
  render();
  state.menus.at(-1)!.onPressAction({ nativeEvent: { event: mode } });
};
/** What is in the draft, and what the task is saved with. */
const permission = () => {
  const { runtimeMode, modelSelection } = state.editor!.draft;
  return [
    runtimeMode,
    scheduledTaskAccess(runtimeMode, state.config, project, modelSelection?.instanceId),
  ];
};

beforeEach(() => {
  state.editor = null;
});

it("keeps a task's permission when a model is chosen", () => {
  open("approval-required");
  choose("cursor");
  expect(permission()).toEqual([null, "approval-required"]);
  render();
  expect(state.menus.at(-1)?.accessibilityLabel).toBe("Runtime, Supervised");

  open("auto");
  choose("pi");
  expect(permission()).toEqual([null, "approval-required"]);
  choose("codex");
  expect(permission()).toEqual([null, "auto"]);

  pick("approval-required");
  choose("cursor");
  expect(permission()).toEqual(["approval-required", "approval-required"]);
  pick("auto");
  expect(permission()).toEqual(["auto", "auto"]);
});

it("still gives a thread a mode that the chosen model's provider offers", () => {
  open("approval-required");
  const onUpdateRuntimeMode = vi.fn();
  render(
    <ThreadSettingsPickerScreen
      environmentId={EnvironmentId.make("environment")}
      projectId={project.id}
      cwd={null}
      providerGroups={groupByProvider(buildModelOptions(state.config, null, undefined, project.id))}
      selectedModel={selection("codex")}
      prompt=""
      onPromptChange={vi.fn()}
      onSelectModel={vi.fn()}
      onUpdateOptionSelections={vi.fn()}
      runtimeMode="approval-required"
      onUpdateRuntimeMode={onUpdateRuntimeMode}
      onClose={vi.fn()}
    />,
  );
  state.models.get("cursor")!();
  expect(onUpdateRuntimeMode).toHaveBeenCalledExactlyOnceWith("auto-accept-edits");
});

it("says that a run waits where the provider lacks the picked mode", () => {
  expect(scheduledTaskAsks("full-access", ["approval-required"])).toBe(true);
  expect(scheduledTaskAsks("full-access", [])).toBe(false);
  expect(scheduledTaskAsks("full-access", undefined)).toBe(false);
});
