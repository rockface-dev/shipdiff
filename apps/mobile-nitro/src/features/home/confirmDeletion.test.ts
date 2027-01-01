// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { expect, it, vi } from "vite-plus/test";

const confirm = vi.hoisted(() => vi.fn(async (_question: object) => true));

vi.mock("../../ui/uikit.ts", () => ({ confirm }));
vi.mock("../../state/registry.ts", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/server.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const tasks = [{ threadId: "site", projectId: null, title: "Nightly report" }];
  return {
    readEnvironmentScope: () => true,
    serverEnvironment: { scheduledTasksLive: () => Atom.make(AsyncResult.success({ tasks })) },
  };
});
vi.mock("../../state/terminal.ts", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const terminals = [{ threadId: "site", label: "vite", hasRunningSubprocess: true }];
  return { terminalEnvironment: { metadata: () => Atom.make(AsyncResult.success(terminals)) } };
});
vi.mock("../../state/threads.ts", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentThreadShells: { threadShellsAtom: Atom.make([]) } };
});

import { confirmDeletion } from "./confirmDeletion.ts";

it("names what goes with the thread below the app's own question, once for two taps", async () => {
  const thread = { environmentId: "here", id: "site" } as unknown as EnvironmentThreadShell;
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
      "Still running in a terminal, will be stopped: vite",
      "Scheduled task that will be deleted: Nightly report",
    ].join("\n"),
  });
});
