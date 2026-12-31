import * as Atom from "effect/reactivity/Atom";

interface RetainedCommitDraft {
  readonly refName: string | null;
  readonly excluded: ReadonlySet<string>;
  readonly commitMessage: string;
  readonly createdBranch: string | null | undefined;
}

// The sheet unmounts on submit, but a reopened sheet needs to observe the action settling.
export const retainedCommitDraftAtom = Atom.make<ReadonlyMap<string, RetainedCommitDraft>>(
  new Map(),
).pipe(Atom.keepAlive);

export const commitDraftKey = (environmentId: string, cwd: string) =>
  `${environmentId}\u0000${cwd}`;

/** Folders whose last commit left files out. The next quick action would take them along. */
export const leftFilesOut = new Set<string>();

/**
 * Whether a quick action opens the commit sheet instead of committing: a refused commit waits
 * there with its message and files, or files were left out of the last one. The latter asks once,
 * but a draft has no sheet to ask with, so there it stands until a thread has asked.
 */
export const opensCommitSheet = (
  action: string,
  drafts: ReadonlyMap<string, unknown>,
  environmentId: string,
  cwd: string | null,
  isDraft: boolean,
) => {
  if (!action.startsWith("commit") || cwd === null) return false;
  const key = commitDraftKey(environmentId, cwd);
  return (isDraft ? leftFilesOut.has(key) : leftFilesOut.delete(key)) || drafts.has(key);
};
