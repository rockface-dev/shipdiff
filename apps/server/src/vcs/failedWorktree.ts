import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type * as GitVcsDriver from "./GitVcsDriver.ts";

/**
 * Git keeps a worktree whose post-checkout hook failed. When the caller did not name its folder,
 * nobody learns of it: every new try left another copy of the project, and its branch stood in the
 * way of a try with the same name. It goes, unless something in it was changed or committed.
 * Whatever cannot be told for certain keeps it.
 */
export const removeFailedWorktree = Effect.fn("failedWorktree.removeFailedWorktree")(
  function* <E>(
    git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute" | "removeWorktree">,
    failed: {
      readonly cwd: string;
      readonly worktreePath: string;
      /** The branch this attempt made, and the commit it was made at. */
      readonly branch: string;
      readonly start: string | undefined;
      readonly unlock: Effect.Effect<void, E>;
    },
  ) {
    const { cwd, worktreePath, branch, start } = failed;
    const operation = "GitVcsDriver.removeFailedWorktree";
    const fileSystem = yield* FileSystem.FileSystem;
    if (start === undefined || !(yield* fileSystem.exists(worktreePath))) return;
    const read = (...args: ReadonlyArray<string>) =>
      git
        .execute({ operation, cwd: worktreePath, args })
        .pipe(Effect.map(({ stdout }) => stdout.trim()));
    if ((yield* read("symbolic-ref", "HEAD")) !== `refs/heads/${branch}`) return;
    if ((yield* read("rev-list", "--max-count=1", "HEAD", "--not", start, "--")) !== "") return;
    yield* failed.unlock;
    // Without force, this refuses a folder with a changed or an untracked file.
    yield* git.removeWorktree({ cwd, path: worktreePath, force: false });
  },
  (effect, _git, { worktreePath }) =>
    effect.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("kept the worktree of a failed setup", { worktreePath, cause }),
      ),
    ),
);

/**
 * Deletes the branch of a failed attempt, unless it moved: somebody may have committed on it after
 * the look above, or switched away from it, and it is then the only way to that commit. Called once
 * the folder has gone. `git branch -D` refuses a branch that a kept folder still stands on.
 */
export const deleteUnmovedBranch = Effect.fn("failedWorktree.deleteUnmovedBranch")(function* (
  git: Pick<GitVcsDriver.GitVcsDriver["Service"], "resolveCommit" | "deleteLocalBranch">,
  made: { readonly cwd: string; readonly branch: string; readonly start: string | undefined },
) {
  const { cwd, branch, start } = made;
  const { commitSha } = yield* git.resolveCommit({ cwd, revision: `refs/heads/${branch}` });
  if (commitSha === start)
    return yield* git.deleteLocalBranch({ cwd, refName: branch, force: true });
  yield* Effect.logWarning("kept the branch of a failed worktree, it has moved", {
    ...made,
    commitSha,
  });
});
