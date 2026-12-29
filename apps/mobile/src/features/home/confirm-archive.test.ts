// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react-native";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

const state = vi.hoisted(() => ({
  shells: [] as unknown[],
  terminals: [] as { threadId: string; label: string; hasRunningSubprocess: boolean }[],
  dialogs: [] as {
    title: string;
    message: string;
    onConfirm: () => void;
    onCancel: () => void;
  }[],
}));

vi.mock("../../components/ui/Dialog", () => ({
  confirm: (dialog: (typeof state.dialogs)[number]) => state.dialogs.push(dialog),
}));
vi.mock("../../state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../state/atom-registry", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/terminal", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    terminalEnvironment: { metadata: () => Atom.make(AsyncResult.success(state.terminals)) },
  };
});
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: {
      get threadShellsAtom() {
        return Atom.make(state.shells);
      },
    },
  };
});

import { confirmArchive } from "./confirm-archive";

const thread: EnvironmentThreadShell = makeThreadShellFixture({ title: "Site" });

beforeEach(() => {
  state.dialogs = [];
  state.shells = [thread];
  state.terminals = [{ threadId: thread.id, label: "vite", hasRunningSubprocess: true }];
});

it("names what an archive stops, and Cancel archives nothing", async () => {
  for (const [press, answer] of [
    ["onCancel", false],
    ["onConfirm", true],
  ] as const) {
    const asked = confirmArchive([thread], mSource);
    await vi.waitFor(() => expect(state.dialogs).toHaveLength(1));
    const dialog = state.dialogs.pop()!;
    expect(dialog.title).toBe('Archive thread "Site"?');
    expect(dialog.message).toBe("Still running in a terminal, will be stopped: vite");
    dialog[press]();
    expect(await asked).toBe(answer);
  }
});

it("names what a side chat runs, which the archive takes along", async () => {
  const side = makeThreadShellFixture({
    id: ThreadId.make("side"),
    lineage: { ...thread.lineage, parentThreadId: thread.id, sideChat: true },
  });
  state.shells = [thread, side];
  state.terminals = [{ threadId: side.id, label: "node", hasRunningSubprocess: true }];
  const asked = confirmArchive([thread], mSource);
  await vi.waitFor(() => expect(state.dialogs).toHaveLength(1));
  expect(state.dialogs[0]!.message).toBe("Still running in a terminal, will be stopped: node");
  state.dialogs[0]!.onCancel();
  expect(await asked).toBe(false);
});

it("asks nothing when no program runs", async () => {
  state.terminals[0]!.hasRunningSubprocess = false;
  expect(await confirmArchive([thread], mSource)).toBe(true);
  expect(state.dialogs).toEqual([]);
});

it("names what the agent left running in the background", async () => {
  state.terminals = [];
  const working: EnvironmentThreadShell = {
    ...thread,
    pendingBackgroundTasks: [{ kind: "command", taskId: "task", description: "Watch the build" }],
  };
  const asked = confirmArchive([working], mSource);
  await vi.waitFor(() => expect(state.dialogs).toHaveLength(1));
  expect(state.dialogs[0]!.message).toBe(
    "Still running in the background, may be stopped: Watch the build",
  );
  state.dialogs[0]!.onCancel();
  expect(await asked).toBe(false);
});
