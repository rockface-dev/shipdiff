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

/**
 * Whether a quick action opens the commit sheet instead of committing: a refused commit waits
 * there with its message and files, or the last commit left files out.
 */
export const opensCommitSheet = (
  action: string,
  drafts: ReadonlyMap<string, unknown>,
  environmentId: string,
  cwd: string | null,
) => action.startsWith("commit") && cwd !== null && drafts.has(commitDraftKey(environmentId, cwd));
