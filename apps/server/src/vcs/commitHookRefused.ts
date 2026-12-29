import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "./GitVcsDriver.ts";

// `git commit` stops when one of these fails; it ignores how the others end.
const HOOKS_THAT_STOP_A_COMMIT = new Set(["pre-commit", "prepare-commit-msg", "commit-msg"]);

/**
 * Watches a commit's hooks, so that a refusal names the hook. Its output stays out of the error,
 * as for a push hook: it can hold anything, credentials included.
 */
export function watchCommitHooks(progress: GitVcsDriver.ExecuteGitProgress | undefined) {
  let refusal: string | null = null;
  return {
    progress: {
      ...progress,
      onHookFinished: (hook) => {
        if (HOOKS_THAT_STOP_A_COMMIT.has(hook.hookName) && !hook.nested && hook.exitCode !== 0) {
          const status = hook.exitCode === null ? "failed" : `exited with status ${hook.exitCode}`;
          refusal = `The ${hook.hookName} hook ${status}, so nothing was committed. Commit from a terminal to see its output.`;
        }
        return progress?.onHookFinished?.(hook) ?? Effect.void;
      },
    } satisfies GitVcsDriver.ExecuteGitProgress,
    /** Without the reason: it was read from output that is the hook's, not Git's. */
    nameRefusal: (error: GitCommandError) =>
      refusal === null || error.exitCode === undefined
        ? error
        : new GitCommandError({
            operation: error.operation,
            command: error.command,
            cwd: error.cwd,
            argumentCount: error.argumentCount,
            exitCode: error.exitCode,
            stdoutLength: error.stdoutLength,
            stderrLength: error.stderrLength,
            detail: refusal,
          }),
  };
}
