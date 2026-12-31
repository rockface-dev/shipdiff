import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { WorktreeKeepWhen } from "@t3tools/contracts/settings";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { type M, msg } from "gt-i18n";

import { WORKTREE_KEEP_WHEN } from "./worktreeCleanupSettings.ts";

const DELETED_THREAD_NOTES = {
  "any-local-files": msg("Worktrees with local files, ignored ones too, are kept."),
  "uncommitted-changes": msg(
    "Worktrees with local changes, or with an .env file that differs from the project's, are kept. Other ignored files are deleted.",
  ),
  "tracked-changes": msg(
    "Worktrees with edited tracked files are kept. Untracked and ignored files are deleted, including .env.",
  ),
};

/** What the rule for deleted threads does with a worktree's own files. */
export const deletedThreadWorktreeNote = (keepWhen: WorktreeKeepWhen, keepsOwnEnv: boolean) =>
  keepWhen === "uncommitted-changes" && !keepsOwnEnv
    ? WORKTREE_KEEP_WHEN[keepWhen].description
    : DELETED_THREAD_NOTES[keepWhen];

/** What removing these projects deletes from the disk by that rule. Empty when it is off for all. */
export function removedProjectWorktreeLines(
  members: ReadonlyArray<{ readonly id: ProjectId; readonly environmentId: EnvironmentId }>,
  serverConfigs: ReadonlyMap<EnvironmentId, ServerConfig> | undefined,
  resolve: M,
): string[] {
  const notes = members.flatMap((member) => {
    const config = serverConfigs?.get(member.environmentId);
    if (config === undefined) return [];
    const rules = resolveWorktreeCleanup(config.settings, member.id);
    const { keepsOwnEnvFiles } = config.environment.capabilities;
    return rules.worktreeOnDelete
      ? [resolve(deletedThreadWorktreeNote(rules.worktreeKeepWhen, keepsOwnEnvFiles === true))]
      : [];
  });
  return notes.length === 0
    ? []
    : [
        resolve(
          msg("The project folder stays on disk, but unused worktrees of its threads are deleted."),
        ),
        ...new Set(notes),
      ];
}
