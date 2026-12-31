// oxlint-disable effecttsgo/node-builtin-import -- a hash, and one look that must not wait.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import type * as EventSink from "../orchestration-v2/EventSink.ts";
import { recordNotice, shownRef } from "../orchestration-v2/launchBaseNotice.ts";

interface Place {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  /** The server's own folder: an agent that may write only in its worktree cannot reach it. */
  readonly stateDir: string;
}

const folderOf = ({ path, stateDir }: Place) => path.join(stateDir, "rebuilt-branches");
/**
 * One file for each thread, with a sentence for each branch, until its next turn says them. A
 * thread's id can be longer than a file's name, so the name is a hash of it.
 */
const noteOf = (place: Place, threadId: ThreadId) =>
  place.path.join(
    folderOf(place),
    `${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}.txt`,
  );

/**
 * Notes for the thread that its branch was gone and what it was made from again. A message
 * restores the worktree before it has a run, so the sentence waits for the turn.
 */
export const noteRebuiltBranch = Effect.fn("rebuiltBranch.note")(
  function* (
    place: Place,
    rebuilt: {
      readonly threadId: ThreadId;
      readonly cwd: string;
      readonly worktreePath: string;
      readonly branch: string;
      readonly base: string;
    },
  ) {
    const { threadId, cwd, worktreePath, branch, base } = rebuilt;
    const { fileSystem, path } = place;
    // A failed hook leaves the checkout, any other failure takes it away again.
    if (!(yield* fileSystem.exists(path.join(worktreePath, ".git")))) return;
    yield* fileSystem.makeDirectory(folderOf(place), { recursive: true });
    yield* fileSystem.writeFileString(
      noteOf(place, threadId),
      `Branch ${branch} was not found in ${path.basename(cwd)}, so it was made again from ${shownRef(base)}.\n`,
      { flag: "a" },
    );
  },
  Effect.ignore({ log: true }),
);

/** Says once in the thread what was noted for it. A turn never waits long for it. */
export const sayRebuiltBranches = Effect.fn("rebuiltBranch.say")(
  function* (
    place: Place,
    eventSink: EventSink.EventSinkV2["Service"],
    ids: IdAllocator.IdAllocatorV2["Service"],
    turn: { readonly threadId: ThreadId; readonly runId: RunId },
  ) {
    const { fileSystem } = place;
    const note = noteOf(place, turn.threadId);
    // Every turn asks this, and hardly one has a note: asked at once, it opens no gap in its start.
    if (!NodeFS.existsSync(note)) return;
    const sentences = new Set((yield* fileSystem.readFileString(note)).trim().split("\n"));
    yield* recordNotice(eventSink, ids, {
      ...turn,
      signal: "rebuilt-branch",
      title: "Branch not found",
      message: [...sentences].join(" "),
    });
    yield* fileSystem.remove(note, { force: true });
  },
  Effect.timeout("5 seconds"),
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not say that a thread's branch was made again", { cause }),
  ),
);
