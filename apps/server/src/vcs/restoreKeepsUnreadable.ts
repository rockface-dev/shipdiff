import { quoteGitPatchPath, unquoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

/**
 * What `git add` left out, by its English messages. For a file it fails, or goes on with
 * --ignore-errors; for a whole folder it only warns and ends with 0. A tracked file that it cannot
 * even look at is in a folder that nobody may enter: that one counts, with all that is in it.
 */
export const findSkipped = (stderr: string, prefix: string): ReadonlyArray<string> => {
  const messages =
    /^(?:error: unable to index file|warning: could not open directory) '([\s\S]+?)\/?'(?:$|: )/gm;
  const barred =
    /^(?!error: |warning: |fatal: )(.+)\/[^/\n]+: (?:Permission denied|Operation not permitted)$/gm;
  const paths = [messages, barred].flatMap((pattern) =>
    Array.from(stderr.matchAll(pattern), ([, file = ""]) => file),
  );
  return Array.from(new Set(paths))
    .filter((file) => file.startsWith(prefix) && file.length > prefix.length)
    .map((file) => file.slice(prefix.length));
};

/** Ends a checkpoint's message, so that a restore knows them after a restart too. */
export const skippedTrailers = (paths: ReadonlyArray<string>) =>
  paths.map((file) => `\nT3-Skipped: ${quoteGitPatchPath(file)}`).join("");

/** Of one checkpoint's message or of several. */
export const readSkipped = (message: string): ReadonlyArray<string> => {
  const quoted = Array.from(message.matchAll(/^T3-Skipped: ([^\n]+)/gm), ([, file = ""]) => file);
  return Array.from(new Set(quoted), (file) => unquoteGitPatchPath(file));
};

/**
 * The paths a restore leaves alone, given the messages of the checkpoint and of the snapshot of
 * how the folder is now. The one has no copy of them to restore, or only the committed one, and
 * the other none to undo the restore with. What is gone comes back as the checkpoint has it.
 */
export const findSkippedToKeep = <E>(
  fileSystem: Pick<FileSystem.FileSystem, "exists">,
  cwd: string,
  messages: Effect.Effect<{ readonly stdout: string }, E>,
) =>
  Effect.flatMap(messages, ({ stdout }) =>
    Effect.filter(
      readSkipped(stdout),
      (file) => fileSystem.exists(`${cwd}/${file}`).pipe(Effect.orElseSucceed(() => true)),
      { concurrency: 32 },
    ),
  );

/**
 * The files and links of a checkpoint that are folders now, with one of these paths in them. To
 * bring one back, Git would first remove that folder with all that is in it. Asks for each depth
 * by itself: given a folder and one inside it, `git ls-tree` lists all that is beside the latter.
 */
export const findFilesAbove = <E>(
  paths: ReadonlyArray<string>,
  listTree: (pathspecs: ReadonlyArray<string>) => Effect.Effect<{ readonly stdout: string }, E>,
) => {
  const depths: Array<Set<string>> = [];
  for (const file of paths) {
    for (const [depth, { index }] of Array.from(file.matchAll(/\//g)).entries()) {
      (depths[depth] ??= new Set()).add(file.slice(0, index));
    }
  }
  return Effect.forEach(depths, (folders) =>
    Effect.map(listTree(Array.from(folders, (folder) => `:(literal)${folder}`)), ({ stdout }) =>
      stdout
        .split("\0")
        .map((entry) => /^\d+ blob \w+\t([\s\S]+)$/.exec(entry)?.[1] ?? "")
        .filter((file) => folders.has(file)),
    ),
  ).pipe(Effect.map((found) => found.flat()));
};

/**
 * Makes `git clean` pass over these paths. Do not exclude them by a pathspec as well: clean then
 * removes a folder with only untracked files as a whole, these too. Without a prefix, the same
 * path in any folder.
 */
export const keepWhenCleaning = (paths: ReadonlyArray<string>, prefix: string | undefined) =>
  paths.flatMap((file) => [
    "-e",
    (prefix === undefined ? "**/" : "/") + `${prefix ?? ""}${file}`.replace(/[[\]*?\\ ]/g, "\\$&"),
  ]);
