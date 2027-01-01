// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react-native";
import { expect, it, vi } from "vite-plus/test";

import { makeRawThreadShell, makeThreadShellFixture } from "../../test-fixtures";

const state = vi.hoisted(() => ({ threadId: "", family: [] as unknown[], confirm: vi.fn() }));

vi.mock("../../components/ui/Dialog", () => ({ confirm: state.confirm }));
vi.mock("../../state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../state/atom-registry", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/server", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const tasks = () => [{ threadId: state.threadId, projectId: null, title: "Nightly report" }];
  const configs = new Map([["environment-test", { shellThreadFamilies: true }]]);
  return {
    environmentServerConfigsAtom: Atom.make(configs),
    serverEnvironment: {
      scheduledTasksLive: () => Atom.make(() => AsyncResult.success({ tasks: tasks() })),
    },
  };
});
vi.mock("../../state/terminal", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const terminals = () => [{ threadId: "idle-agent", label: "vite", hasRunningSubprocess: true }];
  return {
    terminalEnvironment: { metadata: () => Atom.make(() => AsyncResult.success(terminals())) },
  };
});
vi.mock("../../state/orchestration", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  // A new one for each request: an atom keeps its first answer.
  const threadFamily = () => Atom.make(() => AsyncResult.success({ threads: state.family }));
  return { orchestrationEnvironment: { threadFamily } };
});
vi.mock("../../state/projects", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentProjects: { projectsAtom: Atom.make([]) } };
});
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentThreadShells: { threadShellsAtom: Atom.make([]) } };
});

import { confirmDeletion } from "./confirm-deletion";

it("asks about the thread that was pressed last, and ends the question before it as Cancel", async () => {
  const thread = (id: string) => makeThreadShellFixture({ id: ThreadId.make(id) });
  const question = (title: string) => ({
    title,
    confirmText: "Delete",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
  });
  const [older, newer] = [question("Older"), question("Newer")];
  const first = confirmDeletion([thread("older")], mSource, older);
  await Promise.all([first, confirmDeletion([thread("newer")], mSource, newer)]);
  expect(older.onCancel).toHaveBeenCalledOnce();
  expect(newer.onCancel).not.toHaveBeenCalled();
  expect(state.confirm.mock.calls.map(([{ title }]) => title)).toEqual(["Newer"]);
  state.confirm.mockClear();
});

it("names what goes with the thread and its idle subagent below the app's own question, once for two taps", async () => {
  const thread = makeThreadShellFixture({ id: ThreadId.make("site"), title: "Site" });
  state.threadId = thread.id;
  // The phone's own list leaves it out, and the archived thread that is asked about too.
  const lineage = {
    rootThreadId: thread.id,
    parentThreadId: thread.id,
    relationshipToParent: "subagent" as const,
  };
  const projectId = ProjectId.make("shop");
  state.family = [makeRawThreadShell({ id: ThreadId.make("idle-agent"), projectId, lineage })];
  const question = {
    title: "Delete thread?",
    message: "It goes.",
    confirmText: "Delete",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
  };
  const first = confirmDeletion([thread], mSource, question);
  await confirmDeletion([thread], mSource, question);
  expect(question.onCancel).toHaveBeenCalledOnce();
  await first;
  expect(state.confirm).toHaveBeenCalledExactlyOnceWith({
    ...question,
    message: [
      "It goes.",
      "Threads its agents started in other projects will be deleted too: 1 (shop)",
      "Still running in a terminal, will be stopped: vite",
      "Scheduled task that will be deleted: Nightly report",
    ].join("\n"),
  });
});
