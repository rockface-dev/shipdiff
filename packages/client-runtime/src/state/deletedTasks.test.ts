import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import {
  deletedProjectTaskLines,
  deletedTaskLines,
  endedWatchLines,
  readDeletionLists,
} from "./deletedTasks.ts";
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
  const named = [
    "Still running in a terminal, will be stopped: vite, tail",
    "Scheduled tasks that will be deleted: 2",
  ];
  expect(deletedProjectTaskLines([project], [ref("handed-over")], lists, mSource)).toEqual(named);
  // A thread that its captain runs is named by the server and, at work, in the list as well.
  const both = [ref("side"), ref("handed-over")];
  expect(deletedProjectTaskLines([project], both, lists, mSource)).toEqual(named);
});

it("says that it could not check a list that does not come, and asks for none it may not read", async () => {
  const never = Atom.make(AsyncResult.initial<never>());
  const unchecked =
    "Could not check for scheduled tasks and running programs. Those would be deleted or stopped too.";
  const lines = async (
    tasks: Atom.Atom<AsyncResult.AsyncResult<never>> | null,
    terminals: null | typeof never,
  ) => {
    const quiet = feeds([], []);
    const source = { ...quiet, tasks: () => tasks ?? quiet.tasks(), terminals: () => terminals };
    const lists = await readDeletionLists(source, [here], 0);
    return [
      deletedTaskLines([ref("parent")], lists, mSource),
      deletedProjectTaskLines([{ environmentId: here, id: A }], [], lists, mSource),
    ];
  };
  expect(await lines(never, null)).toEqual([[unchecked], [unchecked]]);
  expect(await lines(null, never)).toEqual([[unchecked], [unchecked]]);
  expect(await lines(null, null)).toEqual([[], []]);
});

it("names the threads of an archived captain that stop watching a pull request", () => {
  const watch = { taskId: "pull-request-watch:1", kind: "monitor" };
  const watching = (id: string, lineage: object, over: object = {}) =>
    ({ ...shell(id, lineage), title: id, pendingBackgroundTasks: [watch], ...over }) as never;
  const captain = watching("captain", {}, { captain: { at: "now" } });
  const below = { parentThreadId: "captain", relationshipToParent: "subagent" };
  const shells = [
    captain,
    watching("months of talk", below),
    watching("idle", below, { pendingBackgroundTasks: [] }),
    watching("another's", {}),
  ];
  expect(endedWatchLines([captain], shells, mSource)).toEqual([
    "Still watching a pull request, will stop: months of talk",
  ]);
  expect(endedWatchLines([shells[1]!], shells, mSource)).toEqual([]);
});
