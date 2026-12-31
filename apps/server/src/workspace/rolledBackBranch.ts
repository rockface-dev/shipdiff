import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

/**
 * Deletes the branch of a checkout that was rolled back, unless a commit is on it and nowhere else:
 * a setup can run for minutes, and somebody may have worked in a repository that was ready. Asked of
 * Git, as a project's own layout command does not say where its branch began. Call it once the
 * checkout's folder has gone. A branch that Git cannot tell about fails this, and stays.
 */
export const deleteRolledBackBranch = Effect.fn("rolledBackBranch.deleteRolledBackBranch")(
  function* <E>(
    git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">,
    remove: Effect.Effect<void, E>,
    { cwd, branch }: { readonly cwd: string; readonly branch: string },
  ) {
    const { stdout } = yield* git.execute({
      operation: "rolledBackBranch.deleteRolledBackBranch",
      cwd,
      args: [
        "rev-list",
        "--max-count=1",
        `refs/heads/${branch}`,
        "--not",
        "HEAD",
        `--exclude=${branch}`,
        "--branches",
        "--remotes",
        "--tags",
        "--",
      ],
    });
    const commitSha = stdout.trim();
    if (commitSha === "") return yield* remove;
    yield* Effect.logWarning("kept the branch of a failed setup, a commit is only there", {
      cwd,
      branch,
      commitSha,
    });
  },
);
