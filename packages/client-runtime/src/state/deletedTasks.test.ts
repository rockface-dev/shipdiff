import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { deletedProjectTaskLines, deletedTaskLines, readDeletionLists } from "./deletedTasks.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const here = EnvironmentId.make("here");
const A = ProjectId.make("project-a");
const B = ProjectId.make("project-b");

const shell = (id: string, lineage: object = {}) =>
  ({
    environmentId: here,
    id: ThreadId.make(id),
    projectId: A,
    pendingBackgroundTasks: [],
    lineage: { parentThreadId: null, ...lineage },
  }) as unknown as EnvironmentThreadShell;
const task = (title: string, threadId: string | null, projectId = A) =>
  ({ title, threadId, projectId }) as unknown as ScheduledTask;
const terminal = (threadId: string, label: string) =>
  ({ threadId, label, hasRunningSubprocess: true }) as TerminalSummary;
const ref = (id: string) => ({ environmentId: here, threadId: ThreadId.make(id) });

const feeds = (tasks: ReadonlyArray<ScheduledTask>, terminals: ReadonlyArray<TerminalSummary>) => ({
  registry: AtomRegistry.make(),
  threads: Atom.make([
    shell("parent"),
    shell("side", { parentThreadId: "parent", sideChat: true }),
    shell("helper", { parentThreadId: "side", relationshipToParent: "subagent" }),
    shell("fork", { parentThreadId: "parent", relationshipToParent: "fork" }),
  ]),
  tasks: () => Atom.make(AsyncResult.success({ tasks })),
  terminals: () => Atom.make(AsyncResult.success(terminals)),
});

it("names what goes with a thread and all that is nested in it, and nothing of a fork", async () => {
  const lists = await readDeletionLists(
    feeds(
      [task("Nightly\nreport", "helper"), task("Kept", "fork"), task("New thread", null)],
      [terminal("parent", "vite"), terminal("side", "tail"), terminal("fork", "kept")],
    ),
    [here],
  );
  expect(deletedTaskLines([ref("parent")], lists, mSource)).toEqual([
    "Still running in a terminal, will be stopped: vite, tail",
    "Scheduled task that will be deleted: Nightly report",
  ]);
  expect(deletedTaskLines([ref("helper"), ref("fork")], lists, mSource)).toEqual([
    "Still running in a terminal, will be stopped: kept",
    "Scheduled tasks that will be deleted: 2",
  ]);
});

it("names what goes with a project, its threads in other projects too", async () => {
  const lists = await readDeletionLists(
    feeds(
      [task("Here", "unloaded"), task("There", "handed-over", B), task("Kept", "other", B)],
      [terminal("side", "vite"), terminal("handed-over", "tail"), terminal("other", "kept")],
    ),
    [here],
  );
  const project = { environmentId: here, id: A };
  expect(deletedProjectTaskLines([project], [ref("handed-over")], lists, mSource)).toEqual([
    "Still running in a terminal, will be stopped: vite, tail",
    "Scheduled tasks that will be deleted: 2",
  ]);
});

it("names nothing of a list that does not come, and does not ask for terminals it may not read", async () => {
  const never = Atom.make(AsyncResult.initial<never>());
  const silent = { ...feeds([], []), tasks: () => never, terminals: () => null };
  const lists = await readDeletionLists(silent, [here], 0);
  expect(deletedTaskLines([ref("parent")], lists, mSource)).toEqual([]);
});
