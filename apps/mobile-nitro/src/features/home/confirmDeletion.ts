import { deletedTaskLines, readDeletionLists } from "@t3tools/client-runtime/state/deleted-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { terminalEnvironment } from "../../state/terminal.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { confirm } from "../../ui/uikit.ts";

/** The scheduled tasks and terminals of these servers. One that is silent is not waited for. */
export const readListsForDeletion = (environmentIds: ReadonlyArray<EnvironmentId>) =>
  readDeletionLists(
    {
      registry: appAtomRegistry,
      threads: environmentThreadShells.threadShellsAtom,
      tasks: (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
      terminals: (environmentId) =>
        readEnvironmentScope(environmentId, AuthTerminalReadScope)
          ? terminalEnvironment.metadata({ environmentId, input: null })
          : null,
    },
    environmentIds,
  );

let reading = false;

/** `confirm` for a deletion: it also names what the server stops and deletes with the threads. */
export async function confirmDeletion(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  request: Parameters<typeof confirm>[0],
): Promise<boolean> {
  // A second tap while the lists are read would put the question twice.
  if (reading) return false;
  reading = true;
  const lists = await readListsForDeletion(threads.map((thread) => thread.environmentId)).finally(
    () => {
      reading = false;
    },
  );
  const refs = threads.map(({ environmentId, id }) => ({ environmentId, threadId: id }));
  const lines = deletedTaskLines(refs, lists, m);
  return confirm({ ...request, message: [request.message, ...lines].join("\n") });
}
