import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadFamily } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg } from "gt-i18n";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { projectWorktreeNote } from "../worktreeDeletionNotes.ts";
import { canRemoveFromCaptain } from "./captain.ts";
import { deletedTaskLines, type DeletionLists, withNestedThreads } from "./deletedTasks.ts";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
  scopeThreadShell,
} from "./models.ts";
import { readWithin } from "./runningPrograms.ts";
import {
  COULD_NOT_CHECK_ELSEWHERE,
  elsewhereTitle,
  elsewhereWorktreeLine,
  takenOverLines,
  threadsElsewhereLine,
} from "./threadsElsewhere.ts";

/**
 * Whether a captain took this thread over: then it is a person's own, and comes back when the
 * captain ends. Where the server does not say so, it is one that the captain can give back and did
 * not start as a task.
 */
const isTakenOver = (
  { source, forkedFrom }: EnvironmentThreadShell,
  parent: EnvironmentThreadShell | undefined,
) =>
  source.takenOver != null ||
  (parent?.captain != null &&
    canRemoveFromCaptain(source, parent.id) &&
    forkedFrom?.type !== "node");

let newest: { readonly key: string; readonly replace: (answer: null) => void } | null = null;

/**
 * Reads what a question will say. The same threads pressed again meanwhile are asked about once;
 * for others the newer press wins. Null where no question is to be put.
 */
export async function readForNewestQuestion<A>(
  threads: ReadonlyArray<ScopedThreadRef>,
  read: () => Promise<A>,
): Promise<A | null> {
  const key = threads.map(scopedThreadKey).sort().join();
  if (newest?.key === key) return null;
  newest?.replace(null);
  const { promise: replaced, resolve: replace } = Promise.withResolvers<null>();
  const own = { key, replace };
  newest = own;
  return Promise.race([read(), replaced]).finally(() => {
    if (newest === own) newest = null;
  });
}

/** The families of threads that are to be deleted, as their servers tell them. */
export interface DeletedFamilies {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Whether a server did not say. */
  readonly unanswered: boolean;
}

/**
 * Asks the servers that leave idle subagents out of their lists: no client holds those, and they
 * are deleted with their parent. A few at a time, a family once, and one limit for all: what has
 * not come by then is not waited for.
 */
export async function readDeletedFamilies(
  threads: ReadonlyArray<ScopedThreadRef>,
  source: {
    readonly registry: AtomRegistry.AtomRegistry;
    readonly serverConfigs: ReadonlyMap<EnvironmentId, ServerConfig>;
    readonly family: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId; readonly withArchived: true };
    }) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>;
  },
  timeoutMs = 3_000,
): Promise<DeletedFamilies> {
  const waiting = threads.filter(
    ({ environmentId }) => source.serverConfigs.get(environmentId)?.shellThreadFamilies,
  );
  const until = performance.now() + timeoutMs;
  const answered = new Map<string, EnvironmentThreadShell>();
  let unanswered = false;
  const readNext = async () => {
    for (let ref = waiting.shift(); ref !== undefined; ref = waiting.shift()) {
      if (answered.has(scopedThreadKey(ref))) continue;
      const { environmentId, threadId } = ref;
      const left = until - performance.now();
      const family =
        left > 0
          ? await readWithin(
              source.registry,
              source.family({ environmentId, input: { threadId, withArchived: true } }),
              left,
            )
          : null;
      if (family === null) unanswered = true;
      for (const thread of family?.threads ?? []) {
        const shell = scopeThreadShell(environmentId, thread);
        answered.set(scopedThreadKey(scopeThreadRef(environmentId, shell.id)), shell);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, readNext));
  return { threads: [...answered.values()], unanswered };
}

/** What goes with these threads, as lines for the question: what no client holds is in it too. */
export function deletedThreadLines(
  asked: ReadonlyArray<ScopedThreadRef>,
  families: DeletedFamilies,
  held: DeletionLists,
  projects: ReadonlyArray<EnvironmentProject>,
  serverConfigs: ReadonlyMap<EnvironmentId, ServerConfig>,
  m: M,
): string[] {
  // The list's own shell wins: it is kept up to date.
  const shells = new Map(
    [...families.threads, ...held.threads].map((shell) => [
      scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)),
      shell,
    ]),
  );
  const lists = { ...held, threads: [...shells.values()] };
  const askedKeys = new Set(asked.map(scopedThreadKey));
  const titleOf = (environmentId: EnvironmentId, projectId: ProjectId) =>
    elsewhereTitle(
      projects.find(
        (project) => project.environmentId === environmentId && project.id === projectId,
      )?.title ?? projectId,
      m,
    );

  const takenOver = new Map<string, string>();
  let isCaptainArchived = false;
  const elsewhere = new Map<string, EnvironmentThreadShell>();
  const worktreeLines = new Set<string>();
  for (const thread of asked) {
    const root = shells.get(scopedThreadKey(thread));
    const ownNote =
      root === undefined || root.worktreePath === null
        ? null
        : projectWorktreeNote(serverConfigs.get(root.environmentId), root.projectId, m);
    if (ownNote !== null)
      worktreeLines.add(
        `${m(msg("Worktrees are deleted too if no other thread uses them."))} ${ownNote}`,
      );
    for (const key of withNestedThreads([thread], lists.threads)) {
      const nested = shells.get(key);
      if (nested === undefined || askedKeys.has(key)) continue;
      const { environmentId, projectId, worktreePath } = nested;
      const parentId = nested.lineage.parentThreadId;
      const parent =
        parentId === null
          ? undefined
          : shells.get(scopedThreadKey(scopeThreadRef(environmentId, parentId)));
      if (isTakenOver(nested, parent)) {
        takenOver.set(key, nested.title);
        isCaptainArchived ||= parent !== undefined && parent.archivedAt !== null;
      } else if (root !== undefined && projectId !== root.projectId) elsewhere.set(key, nested);
      if (worktreePath === null || worktreePath === root?.worktreePath) continue;
      // The line about the thread's own worktree says it for these too.
      if (ownNote !== null && projectId === root?.projectId) continue;
      const note = projectWorktreeNote(serverConfigs.get(environmentId), projectId, m);
      if (note === null) continue;
      worktreeLines.add(elsewhereWorktreeLine(titleOf(environmentId, projectId), note, m));
    }
  }
  const titles = [...elsewhere.values()].map((thread) =>
    titleOf(thread.environmentId, thread.projectId),
  );
  return [
    ...takenOverLines([...takenOver.values()], m, isCaptainArchived),
    ...(titles.length === 0 ? [] : [threadsElsewhereLine(titles, m)]),
    ...(families.unanswered ? [m(COULD_NOT_CHECK_ELSEWHERE)] : []),
    ...worktreeLines,
    ...deletedTaskLines(asked, lists, m),
  ];
}
