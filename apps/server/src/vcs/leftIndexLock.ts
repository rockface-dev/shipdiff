import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { GIT_INDEX_LOCKED_DETAIL } from "./VcsProcess.ts";

const LEFT_AFTER_MS = 10 * 60_000;
const LEFT_DETAIL =
  "Git's index has been locked for more than 10 minutes, probably by a Git program that was stopped. On the computer where this thread runs, close other Git programs, delete this file, then try again: ";

/**
 * What to tell a person about the lock of a Git index, or false when there is none. An old one is
 * named and never deleted here: a commit holds it for as long as its editor is open.
 */
export const describeIndexLock = Effect.fn("describeIndexLock")(
  function* (fileSystem: FileSystem.FileSystem, lockPath: string) {
    const { mtime } = yield* fileSystem.stat(lockPath);
    const oldest = DateTime.toEpochMillis(yield* DateTime.now) - LEFT_AFTER_MS;
    return Option.exists(mtime, (changedAt) => changedAt.getTime() < oldest)
      ? LEFT_DETAIL + lockPath
      : GIT_INDEX_LOCKED_DETAIL;
  },
  Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false as const)),
);

/** Whether an error's detail is one of these sentences, which a person can act on. */
export const isIndexLockDetail = (detail: string) =>
  detail === GIT_INDEX_LOCKED_DETAIL || detail.startsWith(LEFT_DETAIL);
