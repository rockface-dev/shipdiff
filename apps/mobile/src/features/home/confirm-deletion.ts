import {
  deletedThreadLines,
  readDeletedFamilies,
  readForNewestQuestion,
} from "@t3tools/client-runtime/state/deleted-families";
import { readDeletionLists } from "@t3tools/client-runtime/state/deleted-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { M } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";
import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentProjects } from "../../state/projects";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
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

/** `Dialog.confirm` for a deletion: it also names what the server stops and deletes with the threads. */
export async function confirmDeletion(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  m: M,
  request: ConfirmDialogRequest,
): Promise<void> {
  const refs = threads.map(({ environmentId, id }) => ({ environmentId, threadId: id }));
  const serverConfigs = appAtomRegistry.get(environmentServerConfigsAtom);
  const read = await readForNewestQuestion(refs, () =>
    Promise.all([
      readListsForDeletion(refs.map((ref) => ref.environmentId)),
      readDeletedFamilies(refs, {
        registry: appAtomRegistry,
        serverConfigs,
        family: orchestrationEnvironment.threadFamily,
      }),
    ]),
  );
  if (read === null) return request.onCancel?.();
  const [lists, families] = read;
  const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
  // An archived thread is in neither answer, and what goes with it is measured by its own shell.
  const held = { ...lists, threads: [...threads, ...lists.threads] };
  const lines = deletedThreadLines(refs, families, held, projects, serverConfigs, m);
  Dialog.confirm({ ...request, message: [request.message, ...lines].join("\n") });
}
