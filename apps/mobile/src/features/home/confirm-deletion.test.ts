// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react-native";
import { expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

const state = vi.hoisted(() => ({ threadId: "", confirm: vi.fn() }));

vi.mock("../../components/ui/Dialog", () => ({ confirm: state.confirm }));
vi.mock("../../state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../state/atom-registry", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/server", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const tasks = () => [{ threadId: state.threadId, projectId: null, title: "Nightly report" }];
  return {
    serverEnvironment: {
      scheduledTasksLive: () => Atom.make(() => AsyncResult.success({ tasks: tasks() })),
    },
  };
});
vi.mock("../../state/terminal", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const terminals = () => [{ threadId: state.threadId, label: "vite", hasRunningSubprocess: true }];
  return {
    terminalEnvironment: { metadata: () => Atom.make(() => AsyncResult.success(terminals())) },
  };
});
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentThreadShells: { threadShellsAtom: Atom.make([]) } };
});

import { confirmDeletion } from "./confirm-deletion";

it("names what goes with the thread below the app's own question, once for two taps", async () => {
  const thread = makeThreadShellFixture({ id: ThreadId.make("site"), title: "Site" });
  state.threadId = thread.id;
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
      "Still running in a terminal, will be stopped: vite",
      "Scheduled task that will be deleted: Nightly report",
    ].join("\n"),
  });
});
