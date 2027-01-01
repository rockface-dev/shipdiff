import {
  deletedThreadLines,
  readDeletedFamilies,
  readForNewestQuestion,
} from "@t3tools/client-runtime/state/deleted-families";
import { readDeletionLists } from "@t3tools/client-runtime/state/deleted-tasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { m } from "../../i18n/messages.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { terminalEnvironment } from "../../state/terminal.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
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

/** `confirm` for a deletion: it also names what the server stops and deletes with the threads. */
export async function confirmDeletion(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  request: Parameters<typeof confirm>[0],
): Promise<boolean> {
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
  if (read === null) return false;
  const [lists, families] = read;
  const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
  // An archived thread is in neither answer, and what goes with it is measured by its own shell.
  const held = { ...lists, threads: [...threads, ...lists.threads] };
  const lines = deletedThreadLines(refs, families, held, projects, serverConfigs, m);
  return confirm({ ...request, message: [request.message, ...lines].join("\n") });
}
