import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { field } from "../unknownField.ts";

const parse = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

/** Follows a transcript line by line: whether the main conversation was compacted after `head`. */
function compactionAfter(head: string) {
  let found = false;
  let compacted = false;
  return {
    push(line: string) {
      if (compacted || !line.includes(found ? '"compact_boundary"' : head)) return;
      const entry = parse(line);
      if (!found) found = field(entry, "uuid") === head;
      else
        compacted = field(entry, "subtype") === "compact_boundary" && !field(entry, "isSidechain");
    },
    /** Undefined when these lines do not hold the head. */
    result: () => (found ? compacted : undefined),
  };
}

/** Claude Code's answer to `--resume-session-at` with a message it does not load. */
export const isClaudeResumeHeadNotFound = (error: string) =>
  error.startsWith("No message found with message.uuid");

/**
 * The id of a copy of the session that ends at `head`, when a compaction hides that message from
 * Claude. Undefined when Claude loads it, or when no copy can be made: Claude then answers for
 * itself, and a message it cannot find moves the thread to a new session that says so.
 */
export const copyBeforeCompaction = Effect.fn("claudeRewindCopy.copyBeforeCompaction")(
  function* <E1, E2, E3>(input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly transcriptPath: Effect.Effect<string | undefined, E1>;
    readonly newestLines: (transcriptPath: string) => Effect.Effect<ReadonlyArray<string>>;
    readonly head: string;
    readonly copy: (
      transcriptPath: string,
    ) => Effect.Effect<
      { readonly sessionId: string; readonly keep: Effect.Effect<string, E3> },
      E2,
      Scope.Scope
    >;
  }) {
    const transcriptPath = yield* input.transcriptPath;
    if (transcriptPath === undefined) return undefined;
    const newest = compactionAfter(input.head);
    for (const line of yield* input.newestLines(transcriptPath)) newest.push(line);
    let compacted = newest.result();
    if (compacted === undefined) {
      const whole = compactionAfter(input.head);
      yield* input.fileSystem.stream(transcriptPath).pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => Effect.sync(() => whole.push(line))),
      );
      compacted = whole.result();
    }
    if (compacted !== true) return undefined;
    const { sessionId, keep } = yield* input.copy(transcriptPath);
    yield* Effect.uninterruptible(keep);
    return sessionId;
  },
  Effect.scoped,
  Effect.catch((cause) =>
    Effect.logWarning("orchestration-v2.claude-rewind-copy-failed", { cause }).pipe(
      Effect.as(undefined),
    ),
  ),
);
