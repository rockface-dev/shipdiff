import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

/** Said in the terminal in place of the error, which is a page long. */
export const GIT_IS_MISSING =
  "Git was not found or could not be started on this computer. New project and the view of changes do not work without it.";

/**
 * Whether a lookup failed only because no program `git` could be started: it is not there, or what
 * its first line names is not. A missing folder is another error.
 */
export function isGitMissing<A, E>(result: Exit.Exit<A, E>): boolean {
  let error: unknown = Option.getOrUndefined(Exit.findErrorOption(result));
  while (error instanceof Error) {
    if (PlatformError.isPlatformError(error)) {
      return error.reason._tag === "NotFound" && error.reason.method === "spawn";
    }
    error = error.cause;
  }
  return false;
}
