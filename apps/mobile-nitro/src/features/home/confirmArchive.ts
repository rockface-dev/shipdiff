import { endedWatchLines } from "@t3tools/client-runtime/state/deleted-tasks";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  agentProgramNames,
  archivedSideChats,
  listPrograms,
  readWithin,
  runningProgramNames,
} from "@t3tools/client-runtime/state/running-programs";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope } from "../../state/server.ts";
import { terminalEnvironment } from "../../state/terminal.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { confirm } from "../../ui/uikit.ts";

/**
 * Archiving ends what runs in a thread's terminals, with most agents also what they left running, and
 * unarchiving does not start it again. Asks first when something runs; a server that does not name
 * its terminals in time is not waited for.
 */
export async function confirmArchive(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): Promise<boolean> {
  const shells = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
  const archived = threads
    // A working thread is not archived, so nothing of it stops.
    .filter(({ runtime }) => threadRuntimeCanArchive(runtime))
    .flatMap((thread) => [thread, ...archivedSideChats(thread.environmentId, thread.id, shells)]);
  const running = await Promise.all(
    archived.map(async ({ environmentId, id }) => {
      if (!readEnvironmentScope(environmentId, AuthTerminalReadScope)) return [];
      const terminals = terminalEnvironment.metadata({ environmentId, input: null });
      return runningProgramNames((await readWithin(appAtomRegistry, terminals, 1_500)) ?? [], id);
    }),
  );
  const names = running.flat();
  const agents = archived.flatMap(agentProgramNames);
  const lines = [
    ...(names.length === 0
      ? []
      : [`${m(msg("Still running in a terminal, will be stopped:"))} ${listPrograms(names)}`]),
    ...(agents.length === 0
      ? []
      : [`${m(msg("Still running in the background, may be stopped:"))} ${listPrograms(agents)}`]),
    ...endedWatchLines(archived, shells, m),
  ];
  if (lines.length === 0) return true;
  return confirm({
    title:
      threads.length === 1
        ? m(msg`Archive thread "${{ title: threads[0]!.title }}"?`)
        : m(msg`Archive (${{ count: threads.length }})`),
    message: lines.join("\n"),
    confirmText: m(msg({ context: "verb, thread action" })`Archive`),
    destructive: true,
  });
}
