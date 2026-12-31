// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no time of the last change.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";

/** When a turn ran, in epoch milliseconds. */
export interface TurnTime {
  readonly from: number;
  readonly to: number;
}

/**
 * Whether one of these files, or anything in these folders, was made, last changed or moved there
 * while no turn ran: it is the user's, and when Git ignores it no snapshot has it. What cannot be
 * looked at counts as theirs, and so does an older file that the snapshot from before the turns
 * lacks: it came from elsewhere. A link is looked at, never followed.
 */
export const isAnyMadeOutsideTurns = Effect.fn("isAnyMadeOutsideTurns")(function* (
  topLevel: string,
  paths: ReadonlyArray<string>,
  /** When the first turn that goes started. */
  startedAt: number,
  turns: ReadonlyArray<TurnTime>,
  /** What the snapshot from before that turn has of these. */
  inSnapshot: ReadonlySet<string>,
) {
  const outside = (time: number) =>
    time >= startedAt && !turns.some(({ from, to }) => from <= time && time <= to);
  const isTheirs = (path: string, info: NodeFS.Stats) => {
    // The move of a folder changes this time of its own, and nothing in it.
    if (info.isDirectory()) return outside(info.ctimeMs);
    const changedAt = Math.max(info.mtimeMs, info.ctimeMs);
    if (changedAt < startedAt) return !inSnapshot.has(path.slice(topLevel.length + 1));
    return outside(info.birthtimeMs) || outside(changedAt);
  };
  let found = false;
  const unlessGone = (cause: unknown) => {
    if ((cause as NodeJS.ErrnoException | null)?.code !== "ENOENT") found = true;
    return null;
  };
  // Untraced: it runs for each file of what can be a whole node_modules.
  const lookAt: (path: string) => Effect.Effect<void> = Effect.fnUntraced(function* (path) {
    if (found) return;
    const info = yield* Effect.promise(() => NodeFSP.lstat(path).catch(unlessGone));
    // A name that is no UTF-8 comes with this in it, and nothing is found under that.
    if (path.includes("\uFFFD") || (info !== null && isTheirs(path, info))) found = true;
    if (found || !info?.isDirectory()) return;
    const names = yield* Effect.promise(() => NodeFSP.readdir(path).catch(unlessGone));
    yield* Effect.forEach(names ?? [], (name) => lookAt(`${path}/${name}`), {
      concurrency: 8,
      discard: true,
    });
  });
  yield* Effect.forEach(paths, (path) => lookAt(`${topLevel}/${path.replace(/\/$/, "")}`), {
    discard: true,
  });
  return found;
});
