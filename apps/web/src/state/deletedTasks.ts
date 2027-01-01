import { useAtomMount } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  agentProgramNames,
  archivedSideChats,
  listPrograms,
  runningProgramNames,
} from "@t3tools/client-runtime/state/running-programs";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, msg } from "gt-react";

import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell, readThreadShells } from "./entities";
import { environmentSummaries } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "./session";
import { terminalEnvironment } from "./terminal";

const tasksAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} });

const terminalsAtom = (environmentId: EnvironmentId) =>
  terminalEnvironment.metadata({ environmentId, input: null });

const keptTasksAtom = Atom.make((get) => {
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    get(tasksAtom(environmentId));
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (sessionHasScope(session, AuthTerminalReadScope)) get(terminalsAtom(environmentId));
  }
}).pipe(Atom.withLabel("web-kept-scheduled-tasks"));

/** Keeps every connected computer's tasks and terminals, so that no question waits for them. */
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

/** What runs in these threads' terminals, and what their agents left running, a line for each. */
function stoppedProgramLines(threads: ReadonlyArray<ScopedThreadRef>, m: M): string[] {
  const names = threads.flatMap(({ environmentId, threadId }) =>
    readEnvironmentScope(environmentId, AuthTerminalReadScope)
      ? runningProgramNames(
          AsyncResult.getOrElse(appAtomRegistry.get(terminalsAtom(environmentId)), () => []),
          threadId,
        )
      : [],
  );
  const agents = threads.flatMap((thread) => {
    const shell = readThreadShell(thread);
    return shell === null ? [] : agentProgramNames(shell);
  });
  return [
    ...(names.length === 0
      ? []
      : [`${m(msg("Still running in a terminal, will be stopped:"))} ${listPrograms(names)}`]),
    ...(agents.length === 0
      ? []
      : [`${m(msg("Still running in the background, may be stopped:"))} ${listPrograms(agents)}`]),
  ];
}

/** The programs that an archive of this thread ends, its side chats' too. */
export function archivedProgramLines(thread: ScopedThreadRef, m: M): string[] {
  const { environmentId, threadId } = thread;
  const sideChats = archivedSideChats(environmentId, threadId, readThreadShells());
  return stoppedProgramLines(
    [thread, ...sideChats.map(({ id }) => scopeThreadRef(environmentId, id))],
    m,
  );
}

/** An archive asks nothing by default. It does before it ends a program, as closing a terminal does. */
export const asksBeforeStopping = (stopped: ReadonlyArray<string>) =>
  stopped.length > 0 && getClientSettings().confirmTerminalClose;

/** What the server ends and deletes with these threads, as lines for the question. */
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
  return [
    ...stoppedProgramLines(
      [...deleted].flatMap((key) => parseScopedThreadKey(key) ?? []),
      m,
    ),
    ...taskLines(
      threads.map((thread) => thread.environmentId),
      (environmentId, { threadId }) =>
        threadId !== null && deleted.has(scopedThreadKey(scopeThreadRef(environmentId, threadId))),
      m,
    ),
  ];
}

/**
 * The same for removed projects, whose threads are deleted, also those this page never loaded.
 * `elsewhere` are the threads in other projects that go with them.
 */
export function deletedProjectTaskLines(
  projects: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
  elsewhere: ReadonlyArray<ScopedThreadRef>,
  m: M,
): string[] {
  const keysElsewhere = new Set(elsewhere.map(scopedThreadKey));
  const isRemoved = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
    projects.some((project) => project.environmentId === environmentId && project.id === projectId);
  return [
    ...stoppedProgramLines(
      readThreadShells()
        .filter((thread) => isRemoved(thread.environmentId, thread.projectId))
        .map((thread) => scopeThreadRef(thread.environmentId, thread.id))
        .concat(elsewhere),
      m,
    ),
    ...taskLines(
      projects.map((project) => project.environmentId),
      (environmentId, { threadId, projectId }) =>
        threadId !== null &&
        (isRemoved(environmentId, projectId) ||
          keysElsewhere.has(scopedThreadKey(scopeThreadRef(environmentId, threadId)))),
      m,
    ),
  ];
}
