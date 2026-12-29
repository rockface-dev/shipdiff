import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "./GitVcsDriver.ts";

type ExecuteGit = (
  operation: string,
  cwd: string,
  args: ReadonlyArray<string>,
  options?: { readonly allowNonZeroExit?: boolean },
) => Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError>;

const OPERATION = "GitVcsDriver.leftBehindCommit";

/**
 * Refuses to leave a commit that is on no branch, tag or remote-tracking branch. Git only warns, on
 * a terminal nobody sees here, and later deletes it. A checkpoint of this program does not count: no
 * person finds a commit by it. The folder is named, because the switch can be about another one than
 * the thread's: the project's own.
 */
export const refuseToLeaveCommitBehind = Effect.fn(OPERATION)(function* (
  cwd: string,
  executeGit: ExecuteGit,
) {
  // Exit 1 is a detached HEAD. A branch keeps its own commits, also one without a commit yet.
  const args = ["symbolic-ref", "--quiet", "HEAD"];
  if ((yield* executeGit(OPERATION, cwd, args, { allowNonZeroExit: true })).exitCode !== 1) return;
  const listed = yield* executeGit(OPERATION, cwd, [
    "rev-list",
    "--max-count=1",
    "--abbrev-commit",
    "--ignore-missing",
    "HEAD",
    "--not",
    "--branches",
    "--tags",
    "--remotes",
    // Without it a file that is called HEAD makes the name ambiguous, and Git fails.
    "--",
  ]);
  const commit = listed.stdout.trim();
  if (commit === "") return;
  return yield* new GitCommandError({
    operation: OPERATION,
    command: "git checkout",
    cwd,
    detail: `Commit ${commit} in ${cwd} is on no branch, and switching would leave it behind. Create a new branch there to keep it, or finish the rebase if one is in progress, then switch again.`,
  });
});
