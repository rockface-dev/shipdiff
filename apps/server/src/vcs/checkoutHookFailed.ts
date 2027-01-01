import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "./GitVcsDriver.ts";

/** What is said of a post-checkout hook that failed, also when Git did not run it by itself. */
export const checkoutHookFailure = (exitCode: number | null) =>
  `git worktree add failed: the post-checkout hook ${exitCode === null ? "failed" : `exited with status ${exitCode}`}. Run \`git worktree add\` in a terminal to see its output.`;

/**
 * Watches the hook that `git worktree add` runs at its end, so that its failure names it. Its
 * output stays out of the error, as for a push hook: it can hold anything, credentials included.
 */
export function watchCheckoutHook(progress: GitVcsDriver.ExecuteGitProgress | undefined) {
  let failure: string | null = null;
  return {
    progress: {
      ...progress,
      onHookFinished: (hook) => {
        if (hook.hookName === "post-checkout" && !hook.nested && hook.exitCode !== 0) {
          failure = checkoutHookFailure(hook.exitCode);
        }
        return progress?.onHookFinished?.(hook) ?? Effect.void;
      },
    } satisfies GitVcsDriver.ExecuteGitProgress,
    /** Without the reason: it was read from output that is the hook's, not Git's. */
    nameHook: (error: GitCommandError) =>
      failure === null || error.exitCode === undefined
        ? error
        : new GitCommandError({
            operation: error.operation,
            command: error.command,
            cwd: error.cwd,
            argumentCount: error.argumentCount,
            exitCode: error.exitCode,
            stdoutLength: error.stdoutLength,
            stderrLength: error.stderrLength,
            detail: failure,
          }),
  };
}
