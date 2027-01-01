// oxlint-disable t3code/no-mock-soup-in-tests -- the native views and the connection exist only in the app.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ readElsewhere: vi.fn(), confirmAlert: vi.fn() }));

vi.mock("@effect/atom-react", async () => {
  const { appAtomRegistry } = await import("../../state/registry.ts");
  return { useAtomValue: (atom: never) => appAtomRegistry.get(atom) };
});
vi.mock("nitro-ui-navigation", () => ({ useNavigation: () => ({}), useRoute: vi.fn() }));
vi.mock("../../i18n/messages.ts", async () => {
  const { mSource } = await import("gt-i18n");
  return { m: mSource, useMessages: () => mSource };
});
vi.mock("../../ui/ActivityIndicator.tsx", () => ({ ActivityIndicator: "spinner" }));
vi.mock("../../ui/ContextMenu.tsx", () => ({ ContextMenu: "menu" }));
vi.mock("../../ui/Grouped.tsx", () => ({ GroupedRow: "row", GroupedSection: "section" }));
vi.mock("../../ui/SwipeActions.tsx", () => ({ SwipeActions: "swipe" }));
vi.mock("../../ui/theme.ts", () => ({ useTheme: () => ({}) }));
vi.mock("../../ui/uikit.ts", () => ({ confirmAlert: mocks.confirmAlert, showAlert: vi.fn() }));
vi.mock("./controls.tsx", () => ({ SettingsPage: "page", Note: "note" }));
vi.mock("./ProjectRepositoriesSection.tsx", () => ({ ProjectRepositoriesSection: "section" }));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: (_registry: unknown, command: (input: unknown) => unknown, input: unknown) =>
    command(input),
}));
vi.mock("../../state/registry.ts", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/environments.ts", async () => {
  const { make } = await import("effect/reactivity/Atom");
  const { none } = await import("effect/Option");
  const here = { connection: { phase: "connected" }, entry: { target: { label: "Here" } } };
  const shell = make({ snapshot: none() });
  return {
    environmentPresentations: { presentationsAtom: make(new Map([["here", here]])) },
    environmentShell: { stateValueAtom: () => shell },
  };
});
vi.mock("../../state/newChat.ts", () => ({ moveUnsentNewChats: vi.fn() }));
vi.mock("../../state/projects.ts", async () => {
  const { make } = await import("effect/reactivity/Atom");
  const project = (id: string) => ({
    environmentId: "here",
    id,
    title: id,
    workspaceRoot: `/srv/person/${id}`,
  });
  const group = (id: string) => ({ key: id, label: id, members: [{ project: project(id) }] });
  return {
    projectEnvironment: { threadsElsewhere: mocks.readElsewhere },
    projectGroupsAtom: make([group("site"), group("docs")]),
  };
});
vi.mock("../../state/server.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const session = Atom.make(null);
  const tasks = [{ threadId: "unloaded", projectId: "site", title: "Nightly report" }];
  return {
    environmentSession: { sessionStateAtom: () => session },
    readEnvironmentScope: () => true,
    serverEnvironment: { scheduledTasksLive: () => Atom.make(AsyncResult.success({ tasks })) },
    sessionHasScope: () => true,
  };
});
vi.mock("../../state/orchestration.ts", () => ({ orchestrationEnvironment: {} }));
vi.mock("../../state/terminal.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return { terminalEnvironment: { metadata: () => Atom.make(AsyncResult.success([])) } };
});
vi.mock("../../state/threadList.ts", async () => {
  const { make } = await import("effect/reactivity/Atom");
  const environment = { capabilities: { projectThreadsElsewhere: true } };
  const config = { settings: DEFAULT_SERVER_SETTINGS, environment };
  return { environmentServerConfigsAtom: make(new Map([[EnvironmentId.make("here"), config]])) };
});
vi.mock("../../state/threads.ts", async () => {
  const { make } = await import("effect/reactivity/Atom");
  return {
    environmentProjects: {},
    environmentThreadShells: { threadShellsAtom: make([]) },
    readUnloadedThreadCount: () => 0,
  };
});

import { ProjectsScreen } from "./ProjectsScreen.tsx";

type Drawn = ReactElement<Record<string, unknown> & { readonly children?: ReactNode }>;

const drawn = (node: ReactNode): Drawn[] =>
  [node].flat(9).flatMap((child) => {
    if (child === null || typeof child !== "object" || !("props" in child)) return [];
    const element = child as Drawn;
    return [element, ...drawn(element.props.children)];
  });

/** The project's row as the list draws it now. */
function rowOf(title: string) {
  const swipe = drawn(ProjectsScreen()).find(({ type, key }) => type === "swipe" && key === title)!;
  const row = drawn(swipe).find(({ type }) => type === "row")!;
  return {
    remove: swipe.props.onAction as () => Promise<boolean>,
    // A row that is slid away shows no spinner.
    staysOnFullSwipe: (swipe.props.actions as [{ fullSwipe?: string }])[0].fullSwipe === "close",
    isBusy: (row.props.accessory as Drawn | null)?.type === "spinner",
    isDisabled: row.props.disabled,
  };
}

it("shows that a project's servers are asked, and asks them once however often it is tapped", async () => {
  const answer = Promise.withResolvers<object>();
  mocks.readElsewhere.mockReturnValue(answer.promise);
  mocks.confirmAlert.mockResolvedValue(false);
  expect(rowOf("site")).toMatchObject({
    isBusy: false,
    isDisabled: false,
    staysOnFullSwipe: true,
  });

  const first = rowOf("site").remove();
  expect(rowOf("site")).toMatchObject({ isBusy: true, isDisabled: true });
  expect(rowOf("docs")).toMatchObject({ isBusy: false, isDisabled: false });
  expect(await rowOf("site").remove()).toBe(false);
  expect(await rowOf("docs").remove()).toBe(false);
  answer.resolve({ _tag: "Success", value: { threads: [] } });
  expect(await first).toBe(false);

  expect(mocks.readElsewhere).toHaveBeenCalledOnce();
  expect(mocks.confirmAlert).toHaveBeenCalledOnce();
  expect(mocks.confirmAlert.mock.lastCall![0].message.split("\n")).toContain(
    "Scheduled task that will be deleted: Nightly report",
  );
  expect(rowOf("site")).toMatchObject({ isBusy: false, isDisabled: false });
});
