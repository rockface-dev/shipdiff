// oxlint-disable t3code/no-mock-soup-in-tests -- the native views and the connection exist only in the app.
import { act, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const Children = vi.hoisted(
  () =>
    ({ children }: { children?: ReactNode }) =>
      children,
);
const nothing = vi.hoisted(() => () => null);

vi.mock("react-native", () => ({
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: "ios", isPad: false },
  Pressable: nothing,
  View: Children,
  useWindowDimensions: () => ({ width: 428, height: 926 }),
}));
vi.mock("react-native-reanimated", () => {
  return {
    default: { View: Children },
    Easing: { inOut: () => undefined, cubic: undefined },
    ReduceMotion: { System: "system" },
    runOnJS: (run: unknown) => run,
    useAnimatedStyle: () => ({}),
    useDerivedValue: (read: () => unknown) => ({ value: read() }),
    useSharedValue: (value: unknown) => ({ value, set: () => {} }),
    withTiming: (value: unknown) => value,
  };
});
vi.mock("react-native-safe-area-context", async () => {
  const { createContext } = await import("react");
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  return { SafeAreaInsetsContext: createContext(insets), useSafeAreaInsets: () => insets };
});
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("@effect/atom-react", async () => {
  const { success } = await import("effect/reactivity/AsyncResult");
  return { useAtomValue: () => success({}) };
});
vi.mock("../../native/native-layout-metrics", () => ({ useNativeLayoutMetrics: () => null }));
vi.mock("../../native/AndroidHingeObserver", () => ({ AndroidHingeObserver: nothing }));
vi.mock("../../components/RenderErrorBoundary", () => ({ RenderErrorBoundary: Children }));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1, fabSize: 56 }),
}));
vi.mock("../../lib/root-stack-reset", () => ({}));
vi.mock("../../lib/uuid", () => ({}));
vi.mock("../../state/atom-registry", () => ({}));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../state/new-thread-project", () => ({}));
vi.mock("../../state/preferences", () => ({ mobilePreferencesAtom: {} }));
vi.mock("../../state/project-grouping", () => ({
  resolveMobileProjectGroupingSettings: () => ({ sidebarProjectGroupingMode: "repository" }),
}));
vi.mock("../../state/threads", () => ({}));
vi.mock("../../state/use-thread-pr", () => ({}));
vi.mock("../../state/workspace", () => ({}));
vi.mock("../home/AndroidHomeFab", () => ({ AndroidHomeFabLayout: Children }));
vi.mock("../home/home-list-options", () => ({ HomeListOptionsProvider: Children }));
vi.mock("../home/homeThreadList", () => ({}));
vi.mock("../keyboard/hardwareKeyboardCommands", () => ({ useHardwareKeyboardCommand: () => {} }));
vi.mock("../settings/SettingsWorkspaceLayout", () => ({ SettingsWorkspaceLayout: Children }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAndroidFloatingTabs: () => false,
}));
vi.mock("../threads/new-task-project-selection", () => ({}));
vi.mock("./workspace-inspector-pane", () => ({ WorkspaceInspectorPane: nothing }));
vi.mock("./workspace-inspector-sheet", () => ({ WorkspaceInspectorSheet: nothing }));
vi.mock("./workspace/AndroidWorkspaceNavigation", () => ({ ANDROID_WORKSPACE_RAIL_WIDTH: 80 }));
vi.mock("./workspace/AndroidWorkspaceTabsProvider", () => ({
  useAndroidWorkspaceRoot: () => null,
}));
vi.mock("./workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => null,
  useWorkspaceTabsSelector: () => undefined,
}));
vi.mock("./workspace/WorkspaceThreadSidebar", () => ({ WorkspaceThreadSidebar: nothing }));
vi.mock("./workspace/floating-workspace-tabs", () => ({ floatingTabsMetrics: () => ({ row: 0 }) }));
vi.mock("./workspace/navigation-tabs", () => ({ useEnabledNavigationTabs: () => [] }));
vi.mock("./workspace/useSelectWorkspaceDetail", () => ({}));
vi.mock("./workspace/workspace-detail-selection", () => ({}));
vi.mock("./workspace/workspace-selection-store", () => ({}));
vi.mock("./workspace/workspace-tab-navigation", () => ({}));

import { NativeWorkspaceModeContext } from "../../native/v5-workspace-context";
import { AdaptiveWorkspaceLayout } from "./AdaptiveWorkspaceLayout";

it("keeps an iPhone's navigator, and a sheet open in it, when the native workspace turns on", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const events: string[] = [];
  function Navigator() {
    useEffect(() => {
      events.push("mounted");
      return () => void events.push("unmounted");
    }, []);
    return <p>sheet</p>;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (nativeWorkspace: boolean) =>
    act(() =>
      root.render(
        <NativeWorkspaceModeContext value={nativeWorkspace}>
          <AdaptiveWorkspaceLayout pathname="/" workspaceRouteKey="home" workspaceRouteName="Home">
            <Navigator />
          </AdaptiveWorkspaceLayout>
        </NativeWorkspaceModeContext>,
      ),
    );

  render(false);
  render(true);
  expect(container.textContent).toBe("sheet");
  expect(events).toEqual(["mounted"]);

  act(() => root.unmount());
  vi.unstubAllGlobals();
});
