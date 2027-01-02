import { useAtomMount } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as DeletedFamilies from "@t3tools/client-runtime/state/deleted-families";
import * as DeletedTasks from "@t3tools/client-runtime/state/deleted-tasks";
import { archivedSideChats } from "@t3tools/client-runtime/state/running-programs";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { LocalApi } from "@t3tools/contracts/ipc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { M } from "gt-react";

import { getClientSettings } from "../hooks/useSettings";
import { readArchivedThreadShell } from "../lib/archivedThreadsState";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects, readThreadShell, readThreadShells } from "./entities";
import { orchestrationEnvironment } from "./orchestration";
import { environmentSummaries } from "./presentation";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "./session";
import { terminalEnvironment } from "./terminal";
import { environmentThreadShells } from "./threads";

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

/** The same for a question, which in a page that has just been opened waits for them. */
export const readListsForDeletion = (environmentIds: ReadonlyArray<EnvironmentId>) =>
  DeletedTasks.readDeletionLists(
    {
      registry: appAtomRegistry,
      threads: environmentThreadShells.threadShellsAtom,
      tasks: tasksAtom,
      terminals: (environmentId) =>
        readEnvironmentScope(environmentId, AuthTerminalReadScope)
          ? terminalsAtom(environmentId)
          : null,
    },
    environmentIds,
  );

/** The programs that an archive of this thread ends, its side chats' too, and a captain's watches. */
export function archivedProgramLines(thread: ScopedThreadRef, m: M): string[] {
  const { environmentId, threadId } = thread;
  const lists = readLists();
  const shell = readThreadShell(thread);
  const sideChats = archivedSideChats(environmentId, threadId, lists.threads);
  return [
    ...DeletedTasks.stoppedProgramLines(
      [thread, ...sideChats.map(({ id }) => scopeThreadRef(environmentId, id))],
      lists,
      m,
    ),
    ...DeletedTasks.endedWatchLines(shell === null ? [] : [shell], lists.threads, m),
  ];
}

/** An archive asks nothing by default. It does before it ends a program, as closing a terminal does. */
export const asksBeforeStopping = (stopped: ReadonlyArray<string>) =>
  stopped.length > 0 && getClientSettings().confirmTerminalClose;

/** Puts the question before these threads are deleted, with what goes with them below it. */
export async function confirmDeletion(
  api: LocalApi,
  threads: ReadonlyArray<ScopedThreadRef>,
  question: ReadonlyArray<string>,
  m: M,
): Promise<boolean> {
  const serverConfigs = appAtomRegistry.get(environmentServerConfigsAtom);
  const read = await DeletedFamilies.readForNewestQuestion(threads, () =>
    Promise.all([
      readListsForDeletion(threads.map((thread) => thread.environmentId)),
      DeletedFamilies.readDeletedFamilies(threads, {
        registry: appAtomRegistry,
        serverConfigs,
        family: orchestrationEnvironment.threadFamily,
      }),
    ]),
  );
  if (read === null) return false;
  const [lists, families] = read;
  // An archived thread is in neither answer, and what goes with it is measured by its own shell.
  const archived = threads.flatMap((thread) =>
    readThreadShell(thread) === null ? (readArchivedThreadShell(thread) ?? []) : [],
  );
  const lines = DeletedFamilies.deletedThreadLines(
    threads,
    families,
    { ...lists, threads: [...archived, ...lists.threads] },
    readProjects(),
    serverConfigs,
    m,
  );
  return api.dialogs.confirm([...question, ...lines].join("\n"), { variant: "destructive" });
}
