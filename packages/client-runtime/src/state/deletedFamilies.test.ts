import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadFamily } from "@t3tools/contracts/orchestrationV2";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { expect, it, vi } from "vite-plus/test";

import { deletedThreadLines, readDeletedFamilies } from "./deletedFamilies.ts";
import type { DeletionLists } from "./deletedTasks.ts";
import { type EnvironmentProject, scopeThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const here = EnvironmentId.make("here");
const [A, B] = [ProjectId.make("a"), ProjectId.make("b")];
const ref = (id: string) => ({ environmentId: here, threadId: ThreadId.make(id) });

const raw = (id: string, parent: string | null, over: Partial<typeof v2ThreadShell> = {}) => ({
  ...v2ThreadShell,
  id: ThreadId.make(id),
  projectId: A,
  worktreePath: null,
  lineage: {
    rootThreadId: ThreadId.make("parent"),
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    relationshipToParent: parent === null ? null : ("subagent" as const),
  },
  ...over,
});
const parent = raw("parent", null, { worktreePath: "/srv/person/a-1" });

const serverConfigs = (shellThreadFamilies: boolean, worktreeOnDelete = true) => {
  const storageCleanup = { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeOnDelete };
  const config = {
    shellThreadFamilies,
    settings: { ...DEFAULT_SERVER_SETTINGS, storageCleanup },
    environment: { capabilities: {} },
  };
  return new Map([[here, config as unknown as ServerConfig]]);
};
const projects = [
  { environmentId: here, id: A, title: "Site" },
  { environmentId: here, id: B, title: "Shop" },
] as unknown as ReadonlyArray<EnvironmentProject>;

// A client's own list: an idle subagent is not in it.
const held: DeletionLists = {
  threads: [scopeThreadShell(here, parent)],
  tasks: () => [
    { title: "Nightly report", threadId: "helper", projectId: A } as unknown as ScheduledTask,
  ],
  terminals: () => [
    { threadId: "handed-over", label: "vite", hasRunningSubprocess: true } as TerminalSummary,
  ],
};
const answer = (threads: ReadonlyArray<typeof v2ThreadShell>) =>
  Atom.make(AsyncResult.success({ snapshotSequence: 1, threads } as OrchestrationV2ThreadFamily));

const ownWorktree = expect.stringMatching(
  /^Worktrees are deleted too if no other thread uses them\. ./,
);

it("names what idle subagents take along, which only the server knows", async () => {
  const configs = serverConfigs(true);
  const family = vi.fn(() =>
    answer([
      parent,
      raw("helper", "parent", { worktreePath: "/srv/person/a-2" }),
      raw("shares", "parent", { worktreePath: parent.worktreePath }),
      raw("handed-over", "helper", { projectId: B }),
      // Of the same family, but no child of the thread that is asked about.
      raw("sibling", null, { projectId: B, worktreePath: "/srv/person/b-1" }),
    ]),
  );
  const source = { registry: AtomRegistry.make(), serverConfigs: configs, family };
  const families = await readDeletedFamilies([ref("parent")], source);
  expect(family).toHaveBeenCalledExactlyOnceWith({
    environmentId: here,
    input: { threadId: "parent", withArchived: true },
  });
  const lines = deletedThreadLines([ref("parent")], families, held, projects, configs, mSource);
  expect(lines).toEqual([
    "Threads its agents started in other projects will be deleted too: 1 (Shop)",
    ownWorktree,
    "Still running in a terminal, will be stopped: vite",
    "Scheduled task that will be deleted: Nightly report",
  ]);

  const kept = serverConfigs(true, false);
  expect(
    deletedThreadLines([ref("parent")], families, held, projects, kept, mSource).join("\n"),
  ).not.toContain("worktrees");
});

it("says that it could not check when the server is silent or fails", async () => {
  const silent = Atom.make(AsyncResult.initial<never>());
  const configs = serverConfigs(true);
  const source = { registry: AtomRegistry.make(), serverConfigs: configs, family: () => silent };
  const families = await readDeletedFamilies([ref("parent")], source, 0);
  expect(deletedThreadLines([ref("parent")], families, held, projects, configs, mSource)).toEqual([
    "Could not check whether its agents started threads in other projects. Those would be deleted too.",
    ownWorktree,
  ]);
});

it("does not ask a server whose list leaves no thread out", async () => {
  const family = vi.fn(() => answer([]));
  const configs = serverConfigs(false);
  const source = { registry: AtomRegistry.make(), serverConfigs: configs, family };
  const families = await readDeletedFamilies([ref("parent")], source);
  expect(family).not.toHaveBeenCalled();
  expect(deletedThreadLines([ref("parent")], families, held, projects, configs, mSource)).toEqual([
    ownWorktree,
  ]);
});

it("asks for a few families at a time, and for none that an answer already holds", async () => {
  const ids = Array.from({ length: 20 }, (_, index) => `thread-${index}`);
  const family = vi.fn(() => answer(ids.map((id) => raw(id, null))));
  const source = { registry: AtomRegistry.make(), serverConfigs: serverConfigs(true), family };
  const families = await readDeletedFamilies(ids.map(ref), source);
  expect(family).toHaveBeenCalledTimes(8);
  expect(families.unanswered).toBe(false);
  expect(families.threads.map(({ id }) => id)).toEqual(ids);
});

it("waits for all families together no longer than for one", async () => {
  vi.useFakeTimers();
  try {
    const silent = Atom.make(AsyncResult.initial<never>());
    const family = vi.fn(() => silent);
    const source = { registry: AtomRegistry.make(), serverConfigs: serverConfigs(true), family };
    const ids = Array.from({ length: 20 }, (_, index) => `thread-${index}`);
    const done = vi.fn();
    void readDeletedFamilies(ids.map(ref), source).then(done);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(done).toHaveBeenCalledExactlyOnceWith({ threads: [], unanswered: true });
    expect(family).toHaveBeenCalledTimes(8);
  } finally {
    vi.useRealTimers();
  }
});

it("names what hangs below an archived subagent", async () => {
  const source = {
    registry: AtomRegistry.make(),
    serverConfigs: serverConfigs(true, false),
    family: () =>
      answer([
        parent,
        raw("archived", "parent", { archivedAt: parent.createdAt }),
        raw("below", "archived", { projectId: B }),
      ]),
  };
  const families = await readDeletedFamilies([ref("parent")], source);
  expect(
    deletedThreadLines([ref("parent")], families, held, projects, source.serverConfigs, mSource),
  ).toContain("Threads its agents started in other projects will be deleted too: 1 (Shop)");
});
