import { useAtomMount } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as DeletedTasks from "@t3tools/client-runtime/state/deleted-tasks";
import { archivedSideChats } from "@t3tools/client-runtime/state/running-programs";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { M } from "gt-react";

import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShells } from "./entities";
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

const readLists = (): DeletedTasks.DeletionLists => ({
  threads: readThreadShells(),
  tasks: (environmentId) =>
    AsyncResult.getOrElse(appAtomRegistry.get(tasksAtom(environmentId)), () => null)?.tasks ?? [],
  terminals: (environmentId) =>
    readEnvironmentScope(environmentId, AuthTerminalReadScope)
      ? AsyncResult.getOrElse(appAtomRegistry.get(terminalsAtom(environmentId)), () => [])
      : [],
});

/** The programs that an archive of this thread ends, its side chats' too. */
export function archivedProgramLines(thread: ScopedThreadRef, m: M): string[] {
  const { environmentId, threadId } = thread;
  const sideChats = archivedSideChats(environmentId, threadId, readThreadShells());
  return DeletedTasks.stoppedProgramLines(
    [thread, ...sideChats.map(({ id }) => scopeThreadRef(environmentId, id))],
    readLists(),
    m,
  );
}

/** An archive asks nothing by default. It does before it ends a program, as closing a terminal does. */
export const asksBeforeStopping = (stopped: ReadonlyArray<string>) =>
  stopped.length > 0 && getClientSettings().confirmTerminalClose;

/** What the server ends and deletes with these threads, as lines for the question. */
export const deletedTaskLines = (threads: ReadonlyArray<ScopedThreadRef>, m: M): string[] =>
  DeletedTasks.deletedTaskLines(threads, readLists(), m);

/** The same for removed projects. `elsewhere` are the threads in other projects that go too. */
export const deletedProjectTaskLines = (
  projects: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
  elsewhere: ReadonlyArray<ScopedThreadRef>,
  m: M,
): string[] => DeletedTasks.deletedProjectTaskLines(projects, elsewhere, readLists(), m);
