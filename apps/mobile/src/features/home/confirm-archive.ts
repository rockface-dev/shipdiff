import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  archivedSideChats,
  listPrograms,
  readWithin,
  runningProgramNames,
} from "@t3tools/client-runtime/state/running-programs";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { type M, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { readEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { environmentThreadShells } from "../../state/threads";

/**
 * Archiving ends what runs in a thread's terminals, and unarchiving does not start it again. Asks
 * first when something runs; a server that does not say so in time is not waited for.
 */
export async function confirmArchive(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  m: M,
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
  if (names.length === 0) return true;
  return new Promise((resolve) => {
    void Dialog.confirm({
      title:
        threads.length === 1
          ? m(msg`Archive thread "${{ title: threads[0]!.title }}"?`)
          : m(msg`Archive (${{ count: threads.length }})`),
      message: `${m(msg("Still running in a terminal, will be stopped:"))} ${listPrograms(names)}`,
      confirmText: m(msg({ context: "verb, thread action" })`Archive`),
      destructive: true,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}
