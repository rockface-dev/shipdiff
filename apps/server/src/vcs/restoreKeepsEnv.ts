import { unquoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

/** Makes `git clean` pass over env files, in any case, also inside a folder it would otherwise remove. */
export const KEEP_ENV_FILES = ["-e", ".[eE][nN][vV]*"] as const;

/** Whether `KEEP_ENV_FILES` spares this path. */
export const isEnvFile = (entryPath: string) => /(?:^|\/)\.env/i.test(entryPath);

/**
 * The env files that Git does not track, ignored or not: an earlier restore can have taken the rule
 * back. `kept` maps the checkpoint's paths to the files whose content stays, which is a file `.env`
 * where the checkpoint has a folder. `stayUntracked` are those that HEAD has: the reset after a
 * restore must pass over them, or the next restore takes them for tracked.
 */
export const findEnvFilesToKeep = Effect.fnUntraced(function* <E, E2>(input: {
  /** All paths are relative to it. */
  readonly cwd: string;
  readonly checkpointRef: string;
  readonly checkpointCommit: string;
  /** Env files the checkpoint has and the index lacks. Undefined when they are still to be listed. */
  readonly untracked: ReadonlyArray<string> | undefined;
  /** Runs a Git diff command within what the restore may change. */
  readonly streamDiff: (
    args: ReadonlyArray<string>,
    onLine: (line: string) => void,
  ) => Effect.Effect<unknown, E>;
  readonly fileSystem: Pick<FileSystem.FileSystem, "lstat">;
  readonly ignoreCase: boolean;
  /** Lists what the index has at these pathspecs, NUL-separated. */
  readonly listTracked: (pathspecs: ReadonlyArray<string>) => Effect.Effect<string, E2>;
  readonly filterIgnoredPaths: (
    cwd: string,
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, E2>;
}) {
  const kept = new Map<string, string>();
  const stayUntracked = new Set<string>();
  const result = { kept, stayUntracked };
  // This puts a failed rewind back. The rewind has just written the env files that this checkpoint
  // holds, so the text in the checkpoint is the person's and the one on disk is not.
  if (input.checkpointRef.endsWith("/pre-rewind")) return result;
  const listUntracked = Effect.fnUntraced(function* (commit: string) {
    const listed: Array<string> = [];
    yield* input.streamDiff(
      [
        "-c",
        "core.quotePath=true",
        "diff-index",
        "--cached",
        "--relative",
        "--diff-filter=D",
        "--name-only",
        commit,
      ],
      (line) => {
        const file = unquoteGitPatchPath(line);
        if (isEnvFile(file)) listed.push(file);
      },
    );
    return listed;
  });
  const inCheckpoint = input.untracked ?? (yield* listUntracked(input.checkpointCommit));
  // Without a commit there is no HEAD, and nothing that the reset could bring back.
  const inHead = yield* listUntracked("HEAD").pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );

  // Git refuses to look behind a link, and a file there is not the workspace's own.
  const findOnDisk = Effect.fnUntraced(function* (file: string) {
    for (let end = file.indexOf("/"); ; end = file.indexOf("/", end + 1)) {
      const current = end === -1 ? file : file.slice(0, end);
      const type = yield* input.fileSystem.lstat(`${input.cwd}/${current}`).pipe(
        Effect.map((info) => info.type),
        Effect.orElseSucceed(() => undefined),
      );
      if (type === undefined) return undefined;
      if (end === -1) {
        // The checkpoint's file replaces a folder, unless Git ignores the folder or cannot tell.
        const replaced =
          type === "Directory" &&
          (yield* input
            .filterIgnoredPaths(input.cwd, [current])
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).length > 0;
        return replaced ? undefined : current;
      }
      if (type !== "Directory") return type === "File" && isEnvFile(current) ? current : undefined;
    }
  });
  const found = yield* Effect.forEach(
    new Set([...inCheckpoint, ...inHead]),
    (file) => Effect.map(findOnDisk(file), (onDisk) => ({ file, onDisk })),
    { concurrency: 32 },
  );
  if (!found.some(({ onDisk }) => onDisk !== undefined)) return result;
  // The index can have it by another name than the checkpoint: a file where a folder was, or other
  // letter case. If Git cannot tell, it stays: too much kept does less harm than a lost key.
  const sameName = (file: string) => (input.ignoreCase ? file.toLowerCase() : file);
  const listed = yield* input
    .listTracked([":(icase).env*", ":(icase)*/.env*"])
    .pipe(Effect.orElseSucceed(() => ""));
  // What follows the last NUL is a name that was cut off.
  const tracked = new Set(listed.split("\0").slice(0, -1).map(sameName));
  const [checkpointHas, headHas] = [new Set(inCheckpoint), new Set(inHead)];
  for (const { file, onDisk } of found) {
    if (onDisk === undefined || tracked.has(sameName(onDisk))) continue;
    if (checkpointHas.has(file)) kept.set(file, onDisk);
    if (headHas.has(file)) stayUntracked.add(onDisk);
  }
  return result;
});
