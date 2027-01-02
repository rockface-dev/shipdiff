// oxlint-disable t3code/no-mock-soup-in-tests -- the page's own state and the connection are the inputs here.
import { scopeThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LocalApi } from "@t3tools/contracts/ipc";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { v2ThreadShell } from "../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";

const state = vi.hoisted(() => ({ archived: null as unknown, family: [] as unknown[] }));

vi.mock("../hooks/useSettings", () => ({ getClientSettings: vi.fn() }));
vi.mock("../lib/archivedThreadsState", () => ({ readArchivedThreadShell: () => state.archived }));
vi.mock("../rpc/atomRegistry", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("./entities", () => ({
  readProjects: () => [{ environmentId: "here", id: "shop", title: "Shop" }],
  readThreadShell: () => null,
  readThreadShells: () => [],
}));
vi.mock("./orchestration", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const family = Atom.make(() => AsyncResult.success({ threads: state.family }));
  return { orchestrationEnvironment: { threadFamily: () => family } };
});
vi.mock("./presentation", () => ({ environmentSummaries: {} }));
vi.mock("./server", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const storageCleanup = { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeOnDelete: true };
  const config = {
    shellThreadFamilies: true,
    settings: { ...DEFAULT_SERVER_SETTINGS, storageCleanup },
    environment: { capabilities: {} },
  };
  return {
    environmentServerConfigsAtom: Atom.make(new Map([["here", config]])),
    serverEnvironment: { scheduledTasksLive: () => Atom.make(AsyncResult.success({ tasks: [] })) },
  };
});
vi.mock("./session", () => ({ readEnvironmentScope: () => false }));
vi.mock("./terminal", () => ({ terminalEnvironment: {} }));
vi.mock("./threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentThreadShells: { threadShellsAtom: Atom.make([]) } };
});

import { confirmDeletion } from "./deletedTasks";

it("measures what goes with an archived thread by the thread itself", async () => {
  const environmentId = EnvironmentId.make("here");
  const parent = {
    ...v2ThreadShell,
    projectId: ProjectId.make("site"),
    worktreePath: "/srv/person/site-1",
  };
  const agent = (id: string, over: object) => ({
    ...parent,
    id: ThreadId.make(id),
    lineage: {
      rootThreadId: parent.id,
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    },
    ...over,
  });
  state.archived = scopeThreadShell(environmentId, parent);
  state.family = [
    agent("shares-its-folder", {}),
    agent("handed-over", { projectId: ProjectId.make("shop"), worktreePath: null }),
  ];
  const confirm = vi.fn(async (_question: string) => false);
  const api = { dialogs: { confirm } } as unknown as LocalApi;
  await confirmDeletion(api, [{ environmentId, threadId: parent.id }], ["Delete?"], mSource);
  expect(confirm.mock.lastCall![0].split("\n")).toEqual([
    "Delete?",
    "Threads its agents started in other projects will be deleted too: 1 (Shop)",
    expect.stringMatching(/^Worktrees are deleted too if no other thread uses them\. ./),
  ]);
});
