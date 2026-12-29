// oxlint-disable effecttsgo/global-timers -- the phones wait for a feed in a press, outside any Effect fiber.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentThreadShell } from "./models.ts";

/** What runs in a thread's terminals now. A terminal that only waits at its prompt is not in it. */
export const runningProgramNames = (
  terminals: ReadonlyArray<TerminalSummary>,
  threadId: string,
): string[] =>
  terminals
    .filter((terminal) => terminal.threadId === threadId && terminal.hasRunningSubprocess)
    // A line break in a name would read as a line of the question.
    .map((terminal) => terminal.label.replace(/\s+/g, " "));

/**
 * What a thread's agent left running in the background: a command, a monitor. A subagent is a
 * thread of its own, and a pull request watch runs nothing here. Whether an archive ends it depends
 * on the agent: with most it does, some run it in a process that several threads share.
 */
export const agentProgramNames = (
  thread: Pick<EnvironmentThreadShell, "pendingBackgroundTasks">,
): string[] =>
  thread.pendingBackgroundTasks
    .filter((task) => task.kind !== "subagent" && !isPullRequestWatchTask(task))
    .map((task) => {
      const name = (task.description ?? task.command ?? task.taskId).replace(/\s+/g, " ");
      return name.length > 80 ? `${name.slice(0, 79)}…` : name;
    });

/**
 * The side chats that the server archives with this thread, a working one too. One with subagents at
 * work stays, and neither a subagent nor a side chat's own side chat goes along.
 */
export const archivedSideChats = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): EnvironmentThreadShell[] =>
  threads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.lineage.parentThreadId === threadId &&
      thread.lineage.sideChat === true &&
      thread.archivedAt === null &&
      (thread.runningSubagentCount ?? 0) === 0,
  );

export const listPrograms = (names: ReadonlyArray<string>): string =>
  names.slice(0, 3).join(", ") + (names.length > 3 ? ` (+${names.length - 3})` : "");

/** The first value of a feed that nothing on the screen may hold open; null when it takes longer. */
export const readWithin = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  milliseconds: number,
): Promise<A | null> =>
  new Promise((resolve) => {
    const finish = (value: A | null) => {
      clearTimeout(timer);
      resolve(value);
      // The first call comes from within `subscribe`, before it has returned.
      queueMicrotask(() => stop());
    };
    const timer = setTimeout(finish, milliseconds, null);
    const stop = registry.subscribe(
      atom,
      (result) => {
        if (result._tag === "Success") finish(result.value);
        else if (result._tag === "Failure") finish(null);
      },
      { immediate: true },
    );
  });
