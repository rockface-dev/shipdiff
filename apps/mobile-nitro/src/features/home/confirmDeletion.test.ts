// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import { scopeThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";

const confirm = vi.hoisted(() => vi.fn(async (_question: { readonly message: string }) => true));
const state = vi.hoisted(() => ({ family: null as unknown[] | null, silent: false }));

vi.mock("../../ui/uikit.ts", () => ({ confirm }));
vi.mock("../../state/registry.ts", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/server.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const tasks = [{ threadId: "site", projectId: null, title: "Nightly report" }];
  return {
    readEnvironmentScope: () => true,
    serverEnvironment: {
      scheduledTasksLive: () =>
        Atom.make(() => (state.silent ? AsyncResult.initial() : AsyncResult.success({ tasks }))),
    },
  };
});
vi.mock("../../state/terminal.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const terminals = [{ threadId: "site", label: "vite", hasRunningSubprocess: true }];
  return { terminalEnvironment: { metadata: () => Atom.make(AsyncResult.success(terminals)) } };
});
vi.mock("../../state/threads.ts", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentProjects: { projectsAtom: Atom.make([]) },
    environmentThreadShells: { threadShellsAtom: Atom.make([]) },
  };
});
vi.mock("../../state/threadList.ts", async () => {
  const { Atom } = await import("effect/reactivity");
  const storageCleanup = { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeOnDelete: true };
  const config = {
    shellThreadFamilies: true,
    settings: { ...DEFAULT_SERVER_SETTINGS, storageCleanup },
    environment: { capabilities: {} },
  };
  const configs = new Map([["here", config]]);
  return { environmentServerConfigsAtom: Atom.make(configs) };
});
vi.mock("../../state/orchestration.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const family = () =>
    state.family === null
      ? AsyncResult.fail("no family")
      : AsyncResult.success({ threads: state.family });
  return { orchestrationEnvironment: { threadFamily: () => Atom.make(family) } };
});

import { v2ThreadShell } from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import { confirmDeletion } from "./confirmDeletion.ts";

const shell = (id: string) =>
  scopeThreadShell(EnvironmentId.make("here"), { ...v2ThreadShell, id: ThreadId.make(id) });

it("names what goes with the thread below the app's own question, once for two taps", async () => {
  const thread = shell("site");
  const question = {
    title: "Delete thread?",
    message: "It goes.",
    confirmText: "Delete",
    destructive: true,
  };
  const first = confirmDeletion([thread], question);
  expect(await confirmDeletion([thread], question)).toBe(false);
  expect(await first).toBe(true);
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    ...question,
    message: [
      "It goes.",
      "Could not check whether its agents started threads in other projects. Those would be deleted too.",
      "Still running in a terminal, will be stopped: vite",
      "Scheduled task that will be deleted: Nightly report",
    ].join("\n"),
  });
});

it("names what an idle subagent runs, and that it goes in another project", async () => {
  const lineage = {
    rootThreadId: ThreadId.make("parent"),
    parentThreadId: ThreadId.make("parent"),
    relationshipToParent: "subagent" as const,
  };
  const idle = { ...v2ThreadShell, id: ThreadId.make("site"), projectId: ProjectId.make("shop") };
  state.family = [{ ...idle, lineage }];
  const question = { title: "Delete thread?", message: "It goes.", confirmText: "Delete" };
  await confirmDeletion([shell("parent")], question);
  expect(confirm.mock.lastCall![0].message.split("\n")).toEqual([
    "It goes.",
    "Threads its agents started in other projects will be deleted too: 1 (shop)",
    "Still running in a terminal, will be stopped: vite",
    "Scheduled task that will be deleted: Nightly report",
  ]);
});

it("names the thread's own worktree, and says what it could not check", async () => {
  vi.useFakeTimers();
  state.silent = true;
  try {
    const thread = scopeThreadShell(EnvironmentId.make("here"), {
      ...v2ThreadShell,
      id: ThreadId.make("with-worktree"),
      worktreePath: "/srv/person/site-1",
    });
    state.family = [];
    const question = { title: "Delete?", message: "It goes.", confirmText: "Delete" };
    const asked = confirmDeletion([thread], question);
    await vi.advanceTimersByTimeAsync(1_500);
    await asked;
    expect(confirm.mock.lastCall![0].message.split("\n")).toEqual([
      "It goes.",
      expect.stringMatching(/^Worktrees are deleted too if no other thread uses them\. ./),
      "Could not check for scheduled tasks and running programs. Those would be deleted or stopped too.",
    ]);
  } finally {
    state.silent = false;
    vi.useRealTimers();
  }
});
