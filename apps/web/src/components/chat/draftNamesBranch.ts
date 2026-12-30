import type { DraftThreadState } from "../../composerDraftStore";

type Workspace = Pick<
  DraftThreadState,
  "branch" | "environmentSelection" | "envMode" | "worktreePath" | "workspaceExplicit"
>;

/**
 * Whether a person opened this draft for a branch in the project folder, as with "New thread on
 * main". Any other draft takes the branch the folder stands on, and one that goes from a new
 * worktree to the folder still holds the default base, which means nothing there.
 */
export const draftNamesBranch = (draft: Workspace | null): boolean =>
  draft !== null &&
  draft.branch !== null &&
  draft.envMode === "local" &&
  draft.worktreePath === null &&
  draft.environmentSelection === "manual" &&
  draft.workspaceExplicit === true;
