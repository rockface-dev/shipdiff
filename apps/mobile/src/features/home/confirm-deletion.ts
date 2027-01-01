import { deletedTaskLines, readDeletionLists } from "@t3tools/client-runtime/state/deleted-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { M } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { environmentThreadShells } from "../../state/threads";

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

/** `Dialog.confirm` for a deletion: it also names what the server stops and deletes with the threads. */
export async function confirmDeletion(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  m: M,
  request: ConfirmDialogRequest,
): Promise<void> {
  // A second tap while the lists are read would put the question twice.
  if (reading) return request.onCancel?.();
  reading = true;
  const lists = await readListsForDeletion(threads.map((thread) => thread.environmentId)).finally(
    () => {
      reading = false;
    },
  );
  const refs = threads.map(({ environmentId, id }) => ({ environmentId, threadId: id }));
  const lines = deletedTaskLines(refs, lists, m);
  Dialog.confirm({ ...request, message: [request.message, ...lines].join("\n") });
}
