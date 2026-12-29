// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  shells: [] as unknown[],
  running: "",
  confirm: vi.fn(async (_dialog: { readonly message: string }) => false),
}));

vi.mock("../../ui/uikit.ts", () => ({ confirm: state.confirm }));
vi.mock("../../state/server.ts", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../state/registry.ts", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/terminal.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const terminals = () => [{ threadId: state.running, label: "vite", hasRunningSubprocess: true }];
  return {
    terminalEnvironment: { metadata: () => Atom.make(AsyncResult.success(terminals())) },
  };
});
vi.mock("../../state/threads.ts", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: {
      get threadShellsAtom() {
        return Atom.make(state.shells);
      },
    },
  };
});

import { confirmArchive } from "./confirmArchive.ts";

const shell = (id: string, lineage: object = {}) =>
  ({
    environmentId: "here",
    id,
    title: id,
    runtime: null,
    archivedAt: null,
    pendingBackgroundTasks: [],
    lineage,
  }) as unknown as EnvironmentThreadShell;

it("names what the thread or its side chat runs, and asks nothing when neither does", async () => {
  const thread = shell("site");
  state.shells = [thread, shell("side", { parentThreadId: "site", sideChat: true })];
  for (const running of ["site", "side"]) {
    state.running = running;
    expect(await confirmArchive([thread])).toBe(false);
    expect(state.confirm.mock.lastCall?.[0].message).toBe(
      "Still running in a terminal, will be stopped: vite",
    );
  }
  state.confirm.mockClear();
  state.running = "another thread";
  expect(await confirmArchive([thread])).toBe(true);
  expect(state.confirm).not.toHaveBeenCalled();
});

it("names what the agent left running, below what runs in a terminal", async () => {
  const task = { kind: "command", taskId: "task", description: "Watch the build" };
  const thread = { ...shell("agent"), pendingBackgroundTasks: [task] } as EnvironmentThreadShell;
  state.shells = [thread];
  const line = "Still running in the background, may be stopped: Watch the build";
  state.running = "";
  expect(await confirmArchive([thread])).toBe(false);
  expect(state.confirm.mock.lastCall?.[0].message).toBe(line);
  state.running = "agent";
  expect(await confirmArchive([thread])).toBe(false);
  expect(state.confirm.mock.lastCall?.[0].message).toBe(
    `Still running in a terminal, will be stopped: vite\n${line}`,
  );
});
