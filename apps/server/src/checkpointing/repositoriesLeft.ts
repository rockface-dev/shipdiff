// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no time of the last change.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

import { isRepositoryAt } from "../vcs/decidedSubmodules.ts";
import * as VcsDriver from "../vcs/VcsDriver.ts";
import { WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../vcs/VcsProcess.ts";
import { foldersAbove, type RestoredFolder } from "./restoreBeforeTurn.ts";

const changedAt = (path: string) =>
  Effect.promise(() =>
    NodeFSP.lstat(path).then(
      (info) => Math.max(info.mtimeMs, info.ctimeMs, info.birthtimeMs),
      () => 0,
    ),
  );

const realPath = (path: string) => Effect.promise(() => NodeFSP.realpath(path).catch(() => path));

const lookIn = Effect.fn("findRepositoriesLeft.lookIn")(function* (
  { driver, ...folder }: RestoredFolder,
  known: ReadonlySet<string>,
  since: number,
  onLeft: (name: string) => void,
) {
  const git = (cwd: string, args: ReadonlyArray<string>, allowNonZeroExit = false) =>
    driver
      .execute({
        operation: "CheckpointStore.findRepositoriesLeft",
        cwd,
        args: [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...args],
        // No fetch of what a partial clone lacks: that runs the program its configuration names. An
        // older Git knows only the last one.
        env: { GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
        allowNonZeroExit,
        maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
        // A list cut short would pass for a complete one.
        outputMode: "error",
      })
      .pipe(Effect.map(({ stdout }) => stdout));
  // Git ends the path of a repository with a slash, and goes into every other folder.
  const untracked = (yield* git(folder.cwd, [
    ..."ls-files -z --others --exclude-standard --".split(" "),
    ".",
  ]))
    .split("\0")
    .filter((path) => path.endsWith("/"))
    .map((path) => path.slice(0, -1));
  // Before the first commit there is no HEAD to read.
  const committed = (yield* git(folder.cwd, ["ls-tree", "-r", "-d", "-z", "HEAD"], true))
    .split("\0")
    .filter((entry) => entry.startsWith("160000 "))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
  const isExcluded = (path: string) =>
    folder.excludePaths?.some((one) => path === one || path.startsWith(`${one}/`)) === true;

  const look = Effect.fnUntraced(function* (name: string) {
    const cwd = NodePath.join(folder.cwd, name);
    // In the folder of a submodule that is not checked out, Git would answer for the one around it.
    if (!(yield* isRepositoryAt(folder.cwd, NodePath.normalize(name)))) return;
    if (known.has(yield* realPath(cwd))) return;
    // Moved by a commit, a checkout or a clone, which can leave nothing uncommitted.
    const moves = (yield* git(cwd, ["rev-parse", "--git-path", "logs/HEAD"])).replace(/\r?\n$/, "");
    if ((yield* changedAt(NodePath.resolve(cwd, moves))) >= since) return onLeft(name);
    // Names and times only: a status would run the filters that the configuration in there names.
    const list = "ls-files -z --cached --others --exclude-standard --deduplicate".split(" ");
    const files = (yield* git(cwd, list)).split("\0").filter(Boolean);
    // A file that is gone, also one that Git never had, left its time at the folder it was in.
    const paths = new Set(["", ...files, ...files.flatMap(foldersAbove)]);
    const times = yield* Effect.forEach(paths, (path) => changedAt(NodePath.join(cwd, path)), {
      concurrency: 32,
    });
    if (times.some((time) => time >= since)) onLeft(name);
  });
  yield* Effect.forEach(
    [...untracked, ...committed].filter((name) => !isExcluded(name)),
    (name) =>
      look(name).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not look at a repository that stays as it is", { name, cause }),
        ),
      ),
    { concurrency: 4, discard: true },
  );
});

/**
 * The repositories in the restored folders that stay as they are, though something changed in them
 * since: no snapshot has the files of a clone made there. To be asked once every folder is back, when
 * Git's lists are HEAD's again. Not those that Git ignores, whose files a restore never touches.
 */
export const findRepositoriesLeft = Effect.fn("findRepositoriesLeft")(function* (input: {
  /** All that the rewind put back. */
  readonly restored: ReadonlyArray<RestoredFolder>;
  /** The thread's folders. */
  readonly scopes: ReadonlyArray<{ readonly cwd: string; readonly label?: string }>;
  /** Repositories that are named already. */
  readonly named: ReadonlyArray<{ readonly cwd: string }>;
  readonly since: number;
}) {
  const { restored, scopes, named, since } = input;
  const left: Array<string> = [];
  const prefix = (folder: string) => {
    if (scopes.length < 2) return "";
    const label = scopes.find(({ cwd }) => cwd === folder)?.label;
    return `${label ?? NodePath.basename(folder)}/`;
  };
  yield* Effect.gen(function* () {
    const folders = [...restored, ...named].map(({ cwd }) => cwd);
    const submodules = restored.flatMap((folder) => folder.submodules);
    const known = new Set(yield* Effect.forEach([...folders, ...submodules], realPath));
    yield* Effect.forEach(
      restored,
      (folder) =>
        lookIn(folder, known, since, (name) => {
          if (name.trim() !== "") left.push(`${prefix(folder.cwd)}${name}`.trim());
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not look for repositories that stay", {
              cwd: folder.cwd,
              cause,
            }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
  }).pipe(
    // The files are back by now: this must neither fail the rewind nor hold it up for long.
    Effect.timeout("10 seconds"),
    Effect.catch((cause) =>
      Effect.logWarning("Did not look at every repository that stays", { cause }),
    ),
  );
  return left.toSorted();
});
