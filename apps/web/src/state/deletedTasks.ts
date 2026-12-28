import { useAtomMount } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, msg } from "gt-react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShells } from "./entities";
import { environmentSummaries } from "./presentation";
import { serverEnvironment } from "./server";

const tasksAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} });

const keptTasksAtom = Atom.make((get) => {
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    get(tasksAtom(environmentId));
  }
}).pipe(Atom.withLabel("web-kept-scheduled-tasks"));

/** Keeps every connected computer's task list, so that no question has to wait for one. */
export function ScheduledTaskListKeeper() {
  useAtomMount(keptTasksAtom);
  return null;
}

function taskLines(
  environmentIds: ReadonlyArray<EnvironmentId>,
  isDeleted: (environmentId: EnvironmentId, task: ScheduledTask) => boolean,
  m: M,
): string[] {
  const tasks = [...new Set(environmentIds)].flatMap((environmentId) => {
    const list = AsyncResult.getOrElse(appAtomRegistry.get(tasksAtom(environmentId)), () => null);
    return (list?.tasks ?? []).filter((task) => isDeleted(environmentId, task));
  });
  if (tasks.length === 0) return [];
  // A line break in a title would read as a line of the question.
  return tasks.length === 1
    ? [`${m(msg("Scheduled task that will be deleted:"))} ${tasks[0]!.title.replace(/\s+/g, " ")}`]
    : [`${m(msg("Scheduled tasks that will be deleted:"))} ${tasks.length}`];
}

/** The scheduled tasks the server deletes with these threads, as a line for the question. */
export function deletedTaskLines(threads: ReadonlyArray<ScopedThreadRef>, m: M): string[] {
  // Side chats and subagents are deleted with their parent.
  const nested = readThreadShells().filter(
    ({ lineage }) => lineage.sideChat === true || lineage.relationshipToParent === "subagent",
  );
  const deleted = new Set(threads.map(scopedThreadKey));
  // A Set also visits what is added while it is walked, so nested ones of nested ones count too.
  for (const key of deleted) {
    for (const { environmentId, id, lineage } of nested) {
      if (lineage.parentThreadId === null) continue;
      if (scopedThreadKey(scopeThreadRef(environmentId, lineage.parentThreadId)) !== key) continue;
      deleted.add(scopedThreadKey(scopeThreadRef(environmentId, id)));
    }
  }
  return taskLines(
    threads.map((thread) => thread.environmentId),
    (environmentId, { threadId }) =>
      threadId !== null && deleted.has(scopedThreadKey(scopeThreadRef(environmentId, threadId))),
    m,
  );
}

/** The same for removed projects, whose threads are deleted, also those this page never loaded. */
export function deletedProjectTaskLines(
  projects: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
  m: M,
): string[] {
  return taskLines(
    projects.map((project) => project.environmentId),
    (environmentId, task) =>
      task.threadId !== null &&
      projects.some(
        (project) => project.environmentId === environmentId && project.id === task.projectId,
      ),
    m,
  );
}
