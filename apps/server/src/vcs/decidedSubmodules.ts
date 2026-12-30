// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem cannot look at a link itself.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import type { VcsError } from "@t3tools/contracts/vcs";
import * as Effect from "effect/Effect";

export interface DecidedSubmodule {
  readonly checkpointRef: CheckpointRef;
  /** For one that was gone: asked once it is back. All that is in it goes back to the same. */
  readonly whenBack?: Effect.Effect<CheckpointRef, VcsError>;
}

/** What each submodule goes back to, by its folder. One that is not named is left alone. */
export type DecidedSubmodules = ReadonlyMap<string, DecidedSubmodule>;

/** At `folder`, or anywhere in it. Throws at a folder that cannot be read. */
const holdsRepository = async (folder: string, anywhere: boolean): Promise<boolean> => {
  const files = await NodeFSP.readdir(folder, { withFileTypes: true });
  if (files.some(({ name }) => name === ".git")) return true;
  for (const file of anywhere ? files : []) {
    if (file.isDirectory() && (await holdsRepository(NodePath.join(folder, file.name), true))) {
      return true;
    }
  }
  return false;
};

/**
 * Whether a repository of its own is at `entry` in `cwd`, or `anywhere` in there. One that a link
 * leads to is elsewhere.
 */
export const isRepositoryAt = (cwd: string, entry: string, anywhere = false) =>
  Effect.promise(async () => {
    let at = cwd;
    try {
      for (const name of entry.split(NodePath.sep)) {
        at = NodePath.join(at, name);
        if (!(await NodeFSP.lstat(at)).isDirectory()) return false;
      }
      return await holdsRepository(at, anywhere);
    } catch (cause) {
      return (cause as NodeJS.ErrnoException).code !== "ENOENT";
    }
  });

/** The decided ones right below `cwd` that have a repository. Git may list others by now, or none. */
export const listDecided = (cwd: string, submodules: DecidedSubmodules) => {
  const isIn = (around: string) => (folder: string) =>
    folder.startsWith(NodePath.join(around, NodePath.sep));
  return Effect.filter(Array.from(submodules.keys()).filter(isIn(cwd)), (folder) =>
    isRepositoryAt(cwd, NodePath.relative(cwd, folder)),
  ).pipe(
    Effect.map((inside) => inside.filter((one) => !inside.some((around) => isIn(around)(one)))),
  );
};
