import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import * as DateTime from "effect/DateTime";

/**
 * What a deleted thread notes about its worktree, and changing a rule later does not take it back:
 * what somebody answered when asked about it, and without an answer that it stays while the rule for
 * deleted threads is off. Side chats and subagents go with the same command, and nobody was asked
 * about a worktree of their own, so an answer counts for its path only.
 */
export const worktreeStaysNote = (
  settings: ServerSettings | undefined,
  thread: Pick<OrchestrationV2AppThread, "projectId" | "worktreePath">,
  answer?: { readonly path: string; readonly stays: boolean },
): Pick<OrchestrationV2AppThread, "worktreeStays"> => {
  if (thread.worktreePath === null) return {};
  // Deleted on a phone while the question stood open: the answer takes that note back.
  if (answer?.path === thread.worktreePath)
    return { worktreeStays: answer.stays ? true : undefined };
  return settings === undefined ||
    resolveWorktreeCleanup(settings, thread.projectId).worktreeOnDelete
    ? {}
    : { worktreeStays: true };
};

/** The worktrees, by key, that were to stay when the last of their threads was deleted. */
export const worktreesToStay = (
  deleted: ReadonlyArray<{
    readonly thread: Pick<OrchestrationV2AppThread, "deletedAt" | "worktreeStays">;
    readonly key: string;
  }>,
): ReadonlySet<string> => {
  const last = new Map<string, { readonly at: number; readonly stays: boolean }>();
  for (const { thread, key } of deleted) {
    const { deletedAt, worktreeStays: stays = false } = thread;
    const at = deletedAt === null ? 0 : DateTime.toEpochMillis(deletedAt);
    const before = last.get(key);
    // Deleted in the same moment, as with a project: one that was to stay is enough.
    if (before === undefined || at > before.at || (at === before.at && stays))
      last.set(key, { at, stays });
  }
  return new Set([...last].flatMap(([key, { stays }]) => (stays ? [key] : [])));
};
