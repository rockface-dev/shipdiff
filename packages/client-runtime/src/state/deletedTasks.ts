import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ScheduledTask, ScheduledTaskListResult } from "@t3tools/contracts/scheduledTask";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg } from "gt-i18n";

import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  agentProgramNames,
  listPrograms,
  readWithin,
  runningProgramNames,
} from "./runningPrograms.ts";

/** What a client knows when it asks before a deletion. */
export interface DeletionLists {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly tasks: (environmentId: EnvironmentId) => ReadonlyArray<ScheduledTask>;
  /** None where this device may not read them. */
  readonly terminals: (environmentId: EnvironmentId) => ReadonlyArray<TerminalSummary>;
  /** Whether a server did not say what it schedules or runs. */
  readonly unread?: boolean;
}

/** The feeds of a client that keeps neither list open. */
export interface DeletionFeeds {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threads: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly tasks: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<ScheduledTaskListResult, unknown>>;
  readonly terminals: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, unknown>> | null;
}

/** Reads those feeds for one question. What does not come in time is not waited for. */
export async function readDeletionLists(
  { registry, threads, tasks, terminals }: DeletionFeeds,
  environmentIds: ReadonlyArray<EnvironmentId>,
  timeoutMs = 1_500,
): Promise<DeletionLists> {
  const lists = new Map(
    await Promise.all(
      [...new Set(environmentIds)].map(async (environmentId) => {
        const terminalsAtom = terminals(environmentId);
        const [taskList, terminalList] = await Promise.all([
          readWithin(registry, tasks(environmentId), timeoutMs),
          terminalsAtom && readWithin(registry, terminalsAtom, timeoutMs),
        ]);
        const unread = taskList === null || (terminalsAtom !== null && terminalList === null);
        return [
          environmentId,
          { tasks: taskList?.tasks, terminals: terminalList, unread },
        ] as const;
      }),
    ),
  );
  return {
    threads: registry.get(threads),
    tasks: (environmentId) => lists.get(environmentId)?.tasks ?? [],
    terminals: (environmentId) => lists.get(environmentId)?.terminals ?? [],
    unread: [...lists.values()].some(({ unread }) => unread),
  };
}

const unreadLines = (lists: DeletionLists, m: M) =>
  lists.unread === true
    ? [
        m(
          msg(
            "Could not check for scheduled tasks and running programs. Those would be deleted or stopped too.",
          ),
        ),
      ]
    : [];

function taskLines(
  environmentIds: ReadonlyArray<EnvironmentId>,
  isDeleted: (environmentId: EnvironmentId, task: ScheduledTask) => boolean,
  lists: DeletionLists,
  m: M,
): string[] {
  const tasks = [...new Set(environmentIds)].flatMap((environmentId) =>
    lists.tasks(environmentId).filter((task) => isDeleted(environmentId, task)),
  );
  if (tasks.length === 0) return [];
  // A line break in a title would read as a line of the question.
  return tasks.length === 1
    ? [`${m(msg("Scheduled task that will be deleted:"))} ${tasks[0]!.title.replace(/\s+/g, " ")}`]
    : [`${m(msg("Scheduled tasks that will be deleted:"))} ${tasks.length}`];
}

/** What runs in these threads' terminals, and what their agents left running, a line for each. */
export function stoppedProgramLines(
  threads: ReadonlyArray<ScopedThreadRef>,
  lists: DeletionLists,
  m: M,
): string[] {
  const keys = new Set(threads.map(scopedThreadKey));
  const names = threads.flatMap(({ environmentId, threadId }) =>
    runningProgramNames(lists.terminals(environmentId), threadId),
  );
  const agents = lists.threads
    .filter(({ environmentId, id }) => keys.has(scopedThreadKey(scopeThreadRef(environmentId, id))))
    .flatMap(agentProgramNames);
  return [
    ...(names.length === 0
      ? []
      : [`${m(msg("Still running in a terminal, will be stopped:"))} ${listPrograms(names)}`]),
    ...(agents.length === 0
      ? []
      : [`${m(msg("Still running in the background, may be stopped:"))} ${listPrograms(agents)}`]),
  ];
}

/** The keys of these threads and of all that goes with them: side chats and subagents. */
export function withNestedThreads(
  threads: ReadonlyArray<ScopedThreadRef>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlySet<string> {
  const nested = shells.filter(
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
  return deleted;
}

/**
 * An archived captain's threads stay, out of sight, but the server ends their pull request watches.
 * A list always holds a thread that watches one.
 */
export function endedWatchLines(
  archived: ReadonlyArray<EnvironmentThreadShell>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
  m: M,
): string[] {
  const captains = new Set(
    archived
      .filter(({ captain }) => captain != null)
      .map(({ environmentId, id }) => scopedThreadKey(scopeThreadRef(environmentId, id))),
  );
  const below = withNestedThreads(
    [...captains].flatMap((key) => parseScopedThreadKey(key) ?? []),
    shells,
  );
  const titles = shells.flatMap(({ environmentId, id, pendingBackgroundTasks, title }) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId, id));
    return below.has(key) &&
      !captains.has(key) &&
      pendingBackgroundTasks.some(isPullRequestWatchTask)
      ? [title.replace(/\s+/g, " ")]
      : [];
  });
  return titles.length === 0
    ? []
    : [`${m(msg("Still watching a pull request, will stop:"))} ${listPrograms(titles)}`];
}

/** What the server ends and deletes with these threads, as lines for the question. */
export function deletedTaskLines(
  threads: ReadonlyArray<ScopedThreadRef>,
  lists: DeletionLists,
  m: M,
): string[] {
  const deleted = withNestedThreads(threads, lists.threads);
  return [
    ...stoppedProgramLines(
      [...deleted].flatMap((key) => parseScopedThreadKey(key) ?? []),
      lists,
      m,
    ),
    ...taskLines(
      threads.map((thread) => thread.environmentId),
      (environmentId, { threadId }) =>
        threadId !== null && deleted.has(scopedThreadKey(scopeThreadRef(environmentId, threadId))),
      lists,
      m,
    ),
    ...unreadLines(lists, m),
  ];
}

/**
 * The same for removed projects, whose threads are deleted, also those this client never loaded.
 * `elsewhere` are the threads in other projects that go with them, and those that no list holds.
 */
export function deletedProjectTaskLines(
  projects: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
  elsewhere: ReadonlyArray<ScopedThreadRef>,
  lists: DeletionLists,
  m: M,
): string[] {
  const keysElsewhere = new Set(elsewhere.map(scopedThreadKey));
  const isRemoved = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
    projects.some((project) => project.environmentId === environmentId && project.id === projectId);
  return [
    ...stoppedProgramLines(
      lists.threads
        .filter((thread) => isRemoved(thread.environmentId, thread.projectId))
        .map((thread) => scopeThreadRef(thread.environmentId, thread.id))
        // One at work is in both.
        .filter((ref) => !keysElsewhere.has(scopedThreadKey(ref)))
        .concat(elsewhere),
      lists,
      m,
    ),
    ...taskLines(
      projects.map((project) => project.environmentId),
      (environmentId, { threadId, projectId }) =>
        threadId !== null &&
        (isRemoved(environmentId, projectId) ||
          keysElsewhere.has(scopedThreadKey(scopeThreadRef(environmentId, threadId)))),
      lists,
      m,
    ),
    ...unreadLines(lists, m),
  ];
}
