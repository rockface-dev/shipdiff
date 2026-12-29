import { unquoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

/** Makes `git clean` pass over env files, in any case, also inside a folder it would otherwise remove. */
export const KEEP_ENV_FILES = ["-e", ".[eE][nN][vV]*"] as const;

/** Whether `KEEP_ENV_FILES` spares this path. */
export const isEnvFile = (entryPath: string) => /(?:^|\/)\.env/i.test(entryPath);

/**
 * The env files whose content a restore must leave alone: the checkpoint has an older one, and what
 * is there now is ignored, so no checkpoint can hold it. Maps the checkpoint's paths to what stays:
 * the same path, or a file `.env` where the checkpoint has a folder. All relative to `cwd`.
 */
export const findEnvFilesToKeep = Effect.fnUntraced(function* <E, E2>(input: {
  readonly cwd: string;
  readonly checkpointRef: string;
  /** Env files the checkpoint has and the index lacks. Undefined when they are still to be listed. */
  readonly untracked: ReadonlyArray<string> | undefined;
  /** Runs a Git diff command against the checkpoint, within what the restore may change. */
  readonly streamDiff: (
    args: ReadonlyArray<string>,
    onLine: (line: string) => void,
  ) => Effect.Effect<unknown, E>;
  readonly fileSystem: Pick<FileSystem.FileSystem, "lstat">;
  readonly filterIgnoredPaths: (
    cwd: string,
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, E2>;
}) {
  const kept = new Map<string, string>();
  // This puts a failed rewind back. The rewind has just written the env files that this checkpoint
  // holds, so the text in the checkpoint is the person's and the one on disk is not.
  if (input.checkpointRef.endsWith("/pre-rewind")) return kept;
  let candidates = input.untracked;
  if (candidates === undefined) {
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
      ],
      (line) => {
        const file = unquoteGitPatchPath(line);
        if (isEnvFile(file)) listed.push(file);
      },
    );
    candidates = listed;
  }

  // Git refuses to look behind a link, and a file there is not the workspace's own.
  const findOnDisk = Effect.fnUntraced(function* (file: string) {
    for (let end = file.indexOf("/"); ; end = file.indexOf("/", end + 1)) {
      const current = end === -1 ? file : file.slice(0, end);
      const type = yield* input.fileSystem.lstat(`${input.cwd}/${current}`).pipe(
        Effect.map((info) => info.type),
        Effect.orElseSucceed(() => undefined),
      );
      if (type === undefined) return undefined;
      if (end === -1) return current;
      if (type !== "Directory") return type === "File" && isEnvFile(current) ? current : undefined;
    }
  });
  const found = yield* Effect.forEach(
    candidates,
    (file) => Effect.map(findOnDisk(file), (onDisk) => ({ file, onDisk })),
    { concurrency: 32 },
  );
  const onDisk = [...new Set(found.flatMap((entry) => entry.onDisk ?? []))];
  // If Git cannot tell, they stay: too much kept does less harm than a lost key.
  const notIgnored = new Set(
    yield* input
      .filterIgnoredPaths(input.cwd, onDisk)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
  );
  for (const { file, onDisk } of found) {
    if (onDisk !== undefined && !notIgnored.has(onDisk)) kept.set(file, onDisk);
  }
  return kept;
});
