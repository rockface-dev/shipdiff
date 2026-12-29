// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no time of the last change.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { VcsCheckpointStorageError } from "@t3tools/contracts/vcs";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isEnvFile } from "../vcs/restoreKeepsEnv.ts";
import { readSkipped, skippedTrailers } from "../vcs/restoreKeepsUnreadable.ts";
import * as VcsDriver from "../vcs/VcsDriver.ts";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import { turnStartRef } from "./turnStart.ts";

export interface BeforeTurn {
  /** When the first turn that goes started, in epoch milliseconds. */
  readonly startedAt: number;
  /** That turn's run: the folder may have been kept as it found it. */
  readonly runOrdinal?: number;
  /** The folder as it is now. Without one, it is captured here. */
  readonly currentCheckpointRef?: CheckpointRef;
}

const operation = "CheckpointStore.restoreBeforeTurn";

type Driver = VcsDriver.VcsDriver["Service"];
type RestoreInput = VcsDriver.VcsRestoreCheckpointInput & { readonly beforeTurn?: BeforeTurn };

type Started = { readonly startedAt: DateTime.Utc | null };
type Run = Started & {
  readonly id: string;
  readonly ordinal: number;
  readonly status: string;
  readonly completedAt: DateTime.Utc | null;
  readonly activeAttemptId: string | null;
};

/**
 * When the first turn that goes started, and the run it was. Now when none did: no agent was
 * reached, so nothing in the folder is a turn's.
 */
export const firstStart = Effect.fnUntraced(function* (
  rewind: {
    readonly runsToRollback: ReadonlyArray<Run>;
    readonly providerTurns: ReadonlyArray<Started & { readonly runAttemptId: string | null }>;
    readonly rolledBackAttemptIds: ReadonlyArray<string>;
  },
  checkpoint: {
    readonly capturedAt: DateTime.Utc;
    readonly ordinalWithinScope: number;
    readonly appRunOrdinal: number | null;
  },
  /** All of the thread's, in the order of the runs. */
  records: Effect.Effect<
    {
      readonly runs: ReadonlyArray<Run>;
      readonly attempts: ReadonlyArray<{ readonly id: string; readonly runId: string }>;
    },
    ProjectionStoreV2Error
  >,
) {
  const { runsToRollback, providerTurns, rolledBackAttemptIds } = rewind;
  let runs = runsToRollback;
  let goes = (attemptId: string) => !rolledBackAttemptIds.includes(attemptId);
  if (runs.length === 0) {
    // Asked again. The runs that the last rewind discarded all ended at the same time. It was one
    // to this checkpoint: one further back would have discarded the checkpoint as well.
    const all = yield* records;
    const target = checkpoint.appRunOrdinal ?? checkpoint.ordinalWithinScope;
    const ended = ({ completedAt }: Run) =>
      completedAt === null ? 0 : DateTime.toEpochMillis(completedAt);
    const gone = all.runs.filter((run) => run.status === "rolled_back" && run.ordinal > target);
    const last = Math.max(...gone.map(ended));
    runs = gone.filter((run) => ended(run) === last);
    const ids = new Set(runs.map((run) => run.id));
    const attempts = new Set(all.attempts.filter((one) => ids.has(one.runId)).map(({ id }) => id));
    goes = (attemptId) => attempts.has(attemptId);
  }
  // A run whose start the server never saw confirmed has none, but can have a turn.
  const turns = providerTurns.filter(
    ({ startedAt, runAttemptId }) =>
      startedAt !== null &&
      DateTime.isGreaterThanOrEqualTo(startedAt, checkpoint.capturedAt) &&
      runAttemptId !== null &&
      goes(runAttemptId),
  );
  const starts = [...runs, ...turns].flatMap(({ startedAt }) => startedAt ?? []);
  const startedAt = Math.min(...[...starts, yield* DateTime.now].map(DateTime.toEpochMillis));
  // The first by number: a queued run that others overtook gets a new one when it starts.
  // A later run's snapshot would hold what this one's turn did.
  const run = runs.find(
    (one) =>
      one.startedAt !== null || turns.some((turn) => turn.runAttemptId === one.activeAttemptId),
  );
  return { startedAt, ...(run === undefined ? {} : { runOrdinal: run.ordinal }) };
});

/** A path that differs, with its content in the checkpoint and now. Zeros or empty: Git lists none. */
interface Entry {
  readonly path: string;
  readonly mode: string;
  readonly blob: string;
  readonly blobBefore: string;
}

const isListed = (blob: string) => /[^0]/.test(blob);

/** For `update-index -z --index-info`. */
const line = ({ mode, blob, path }: Omit<Entry, "blobBefore">) => `${mode} ${blob}\t${path}\0`;

const foldersAbove = (path: string) =>
  Array.from(path.matchAll(/\//g), ({ index }) => path.slice(0, index));

const changedAt = (info: NodeFS.Stats) => Math.max(info.mtimeMs, info.ctimeMs, info.birthtimeMs);

/**
 * The files that are as they were before the turn. The system keeps the time of a file's last
 * change, which a program cannot set. One older than the checkpoint came to its path by a move of
 * its folder, or no ignore rule hides it any more: nothing else may hold it, so it goes only when
 * the checkpoint has it in another folder, or its folder was moved or linked after the turn started.
 */
const untouchedByTurn = (
  entries: ReadonlyArray<Entry>,
  stats: ReadonlyMap<string, NodeFS.Stats | null>,
  capturedAt: number,
  startedAt: number,
) => {
  const named = (blob: string, path: string) => blob + path.slice(path.lastIndexOf("/"));
  const inCheckpoint = new Set(
    entries
      .filter((entry) => isListed(entry.blobBefore))
      .map((entry) => named(entry.blobBefore, `/${entry.path}`)),
  );
  // What is added to a folder or taken out of it sets both times; a move only the second.
  const broughtByTurn = (folder: string) => {
    const info = stats.get(folder);
    if (info == null || info.ctimeMs < startedAt) return false;
    return info.ctimeMs > info.mtimeMs || info.isSymbolicLink();
  };
  return entries.filter(({ path, blob, blobBefore }) => {
    const info = stats.get(path);
    if (info == null || info.isDirectory()) return false;
    if (changedAt(info) >= startedAt) return false;
    if (changedAt(info) > capturedAt) return true;
    return (
      !isListed(blobBefore) &&
      !inCheckpoint.has(named(blob, `/${path}`)) &&
      !foldersAbove(path).some(broughtByTurn)
    );
  });
};

type Folder = Pick<RestoreInput, "cwd" | "checkpointRef" | "excludePaths">;

/**
 * A commit of the checkpoint with the files that are as they were before the turn. Null when there
 * is none, or a folder or file became a link in that time. A submodule is a folder of its own.
 */
const combine = Effect.fn("restoreBeforeTurn.combine")(function* (
  driver: Driver,
  { cwd, checkpointRef, excludePaths = [] }: Folder,
  startedAt: number,
  currentCheckpointRef: CheckpointRef,
  withHidden: boolean,
) {
  const git = (args: ReadonlyArray<string>, options?: Partial<Parameters<Driver["execute"]>[0]>) =>
    driver
      .execute({
        operation,
        cwd,
        args,
        maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
        // A list cut short would pass for a complete one.
        outputMode: "error",
        ...options,
      })
      .pipe(Effect.map(({ stdout }) => stdout.replace(/\n$/, "")));
  const diffTree = "-c diff.relative=false diff-tree -r -z --raw --no-renames".split(" ");
  const range = [checkpointRef, currentCheckpointRef, "--", "."];
  const excluded = excludePaths.map((folder) => `:(exclude,literal)${folder}`);
  const readCommit = ["log", "--no-walk", "--no-show-signature", "--format=%ct %P%n%B"];
  const [paths, checkpoint, current, diff] = yield* Effect.all(
    [
      git(["rev-parse", "--show-toplevel", "--absolute-git-dir", "--show-prefix"]),
      git([...readCommit, checkpointRef]),
      git([...readCommit, currentCheckpointRef]),
      git([...diffTree, ...range, ...excluded]),
    ],
    { concurrency: "unbounded" },
  );
  const [topLevel = "", gitDirectory, prefix = ""] = paths.split("\n");
  const [committedAt, ...parents] = checkpoint.split("\n", 1)[0]!.trim().split(" ");
  const capturedAt = Number(
    /^T3-Captured-At: (\d+)$/m.exec(checkpoint)?.[1] ?? `${committedAt}000`,
  );
  const lookAt = (files: Iterable<string>) =>
    Effect.forEach(
      files,
      (file) =>
        Effect.promise(() => NodeFSP.lstat(`${topLevel}/${file}`).catch(() => null)).pipe(
          Effect.map((info) => [file, info] as const),
        ),
      { concurrency: 32 },
    ).pipe(Effect.map((found) => new Map(found)));
  const scratch = <A, E>(use: (directory: string) => Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => NodeFSP.mkdtemp(`${gitDirectory}/t3-before-turn-`),
        catch: (cause) =>
          new VcsCheckpointStorageError({ operation, cwd, stage: "isolate", cause }),
      }),
      use,
      (directory) => Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true })),
    );
  let entries = Array.from(
    diff.matchAll(/:\d{6} (\d{6}) ([0-9a-f]+) ([0-9a-f]+) [ADMT]\0([^\0]+)\0/g),
    ([, mode = "", blobBefore = "", blob = "", path = ""]): Entry => ({
      path,
      mode,
      blob,
      blobBefore,
    }),
  );
  // The restore leaves these alone, and Git could not add them to a tree.
  const unreadable = new Set(readSkipped(current).map((path) => prefix + path));
  entries = entries.filter(({ path }) => !unreadable.has(path));
  const lookAtAll = (all: ReadonlyArray<Entry>) =>
    lookAt(new Set(all.flatMap(({ path }) => [path, ...foldersAbove(path)])));
  const stats = yield* lookAtAll(entries);
  let kept = untouchedByTurn(entries, stats, capturedAt, startedAt);
  const isIgnoreFile = ({ path }: Pick<Entry, "path">) => /(?:^|\/)\.gitignore$/i.test(path);
  if (withHidden && entries.some((entry) => isIgnoreFile(entry) && !kept.includes(entry))) {
    // Its rules go back, and clean then deletes what only the turn's rules hide.
    const list = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--full-name"];
    const hidden = (yield* git([...list, "--directory", "--", ".", ...excluded]))
      .split("\0")
      // A folder that no rule names, but with only ignored content, is followed by its parts.
      .filter(
        (path, at, all) => path !== "" && !(path.endsWith("/") && all[at + 1]?.startsWith(path)),
      );
    const found = yield* lookAt(hidden);
    // Not what is new, most of all a node_modules: nothing of the user's is in it.
    const older = hidden.filter((path) => {
      const info = found.get(path);
      if (info == null) return false;
      return (isIgnoreFile({ path }) ? changedAt(info) : info.birthtimeMs) < startedAt;
    });
    // An ignore file in there stays, and what it hides with it, such as a whole .venv. Not one that
    // the turn wrote: it goes, or back to what it was.
    const own = yield* lookAt(
      older.flatMap((path) => (path.endsWith("/") ? `${path}.gitignore` : [])),
    );
    for (const [path, info] of own)
      if (info?.isFile() && changedAt(info) < startedAt) older.push(path);
    const probed = (path: string) => (path.endsWith("/") ? `${path}t3-probe` : path);
    const stillHidden = yield* scratch(
      Effect.fnUntraced(function* (directory) {
        const env = { GIT_INDEX_FILE: `${directory}/index` };
        const probe = { GIT_INDEX_FILE: `${directory}/probe` };
        const { blob } = entries[0]!;
        yield* git(["read-tree", checkpointRef], { env });
        const own = kept.filter((entry) => isIgnoreFile(entry) && isListed(entry.blob));
        yield* git(["update-index", "-z", "--index-info"], { env, stdin: own.map(line).join("") });
        const rules = yield* git(["ls-files", "-z", "--", ":(top,glob)**/.gitignore"], { env });
        yield* Effect.promise(() => NodeFSP.mkdir(`${directory}/rules`));
        const write = ["checkout-index", "-z", "--stdin", `--prefix=${directory}/rules/`];
        yield* git(write, { cwd: topLevel, env, stdin: rules });
        for (const path of older.filter((file) => isIgnoreFile({ path: file }))) {
          const [from, to] = [`${topLevel}/${path}`, `${directory}/rules/${path}`];
          // One with an exception does not count: clean would delete what it shows.
          yield* Effect.promise(() =>
            NodeFSP.readFile(from, "utf8")
              .then((text) =>
                /^!/m.test(text) ? NodeFSP.rm(to, { force: true }) : NodeFSP.cp(from, to),
              )
              .catch(() => undefined),
          );
        }
        const stdin = older
          .map((path) =>
            line({ path: probed(path), mode: "100644", blob: blob.replace(/./g, "1") }),
          )
          .join("");
        yield* git(["update-index", "-z", "--index-info"], { env: probe, stdin });
        const ignored = ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"];
        return yield* git([`--work-tree=${directory}/rules`, ...ignored], { env: probe });
      }),
    ).pipe(Effect.map((paths) => new Set(paths.split("\0"))));
    const exposed = older.filter((path) => !stillHidden.has(probed(path)));
    // Only these folders: the ignored files of a whole workspace can be too many for one answer.
    // In portions, since Windows takes no command of more than 32,767 characters.
    const portions: Array<Array<string>> = [];
    let length = Infinity;
    for (const folder of exposed.filter((path) => path.endsWith("/"))) {
      const pathspec = `:(top,literal)${folder}`;
      length += pathspec.length + 1;
      if (length > 8_000) {
        portions.push([]);
        length = pathspec.length;
      }
      portions.at(-1)!.push(pathspec);
    }
    const inside = yield* Effect.forEach(portions, (portion) =>
      git([...list, "--", ...portion, ...excluded]),
    );
    const files = [...exposed, ...inside.flatMap((paths) => paths.split("\0"))];
    const known = new Set(entries.map(({ path }) => path));
    const unseen = Array.from(new Set(files))
      .filter((path) => path !== "" && !path.endsWith("/") && !known.has(path) && !isEnvFile(path))
      .map((path): Entry => ({ path, mode: "", blob: "", blobBefore: "" }));
    const unseenStats = yield* lookAtAll(unseen);
    entries = entries.concat(unseen);
    kept = kept.concat(untouchedByTurn(unseen, unseenStats, capturedAt, startedAt));
  }
  if (kept.length === 0) return null;
  // The restore removes a link made since the checkpoint before it writes or deletes there. With the
  // turn's start as the time it would go through this one, out of the folder.
  const folders = yield* Effect.forEach([checkpointRef, currentCheckpointRef], (ref) =>
    git(["ls-tree", "-r", "-d", "-z", "--name-only", "--full-tree", ref]),
  );
  // Git lists no file at some links, such as an ignored one.
  const unlisted = entries.filter(({ blob }) => !isListed(blob)).map(({ path }) => path);
  const linkable = new Set([
    ...folders.join("\0").split("\0"),
    ...unlisted.flatMap((path) => [path, ...foldersAbove(path)]),
  ]);
  linkable.delete("");
  // What stays and is itself a link is one in the combined tree too.
  for (const { blob, blobBefore, path } of kept)
    if (isListed(blob) || !isListed(blobBefore)) linkable.delete(path);
  for (const info of (yield* lookAt(linkable)).values()) {
    if (!info?.isSymbolicLink()) continue;
    if (info.birthtimeMs >= capturedAt && info.birthtimeMs < startedAt) return null;
  }
  // A file that Git does not list is ignored now, or has the name of a listed one but for case.
  const inode = ({ path }: Entry) => `${stats.get(path)?.dev}:${stats.get(path)?.ino}`;
  const listed = new Set(entries.filter(({ blob }) => isListed(blob)).map(inode));
  const fromDisk = (entry: Entry) =>
    !isListed(entry.blob) && !(isListed(entry.blobBefore) && listed.has(inode(entry)));
  const identity = {
    GIT_AUTHOR_NAME: "T3 Code",
    GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
    GIT_COMMITTER_NAME: "T3 Code",
    GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
  };
  const tree = yield* scratch(
    Effect.fnUntraced(function* (directory) {
      const env = { GIT_INDEX_FILE: `${directory}/index` };
      const known = kept.filter((entry) => !fromDisk(entry)).map(line);
      yield* git(["read-tree", checkpointRef], { env });
      yield* git(["update-index", "-z", "--index-info"], { env, stdin: known.join("") });
      // As it is on disk, since no snapshot has it, and clean spares what the index lists.
      const stdin = kept
        .filter(fromDisk)
        .map(({ path }) => `${path}\0`)
        .join("");
      const add = ["update-index", "--add", "--replace", "-z", "--stdin"];
      yield* git(add, { cwd: topLevel, env, stdin });
      return yield* git(["write-tree"], { env });
    }),
  );
  // With the turn's start as its time, the restore does not even rewrite the files that stay.
  // It takes the place of the checkpoint, so it says what either could not read.
  const skipped = skippedTrailers(readSkipped(`${checkpoint}\n${current}`));
  const message = `t3 checkpoint before turn\n\nT3-Captured-At: ${startedAt}${skipped}`;
  const commit = yield* git(
    ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-F", "-"],
    { env: identity, stdin: message },
  );
  return commit;
});

/**
 * Names `combinedRef` what is to be restored, in the folder and in each of its submodules, which
 * have checkpoints of their own under the same names. False when nothing is to be kept anywhere.
 */
const combineAll = Effect.fn("restoreBeforeTurn.combineAll")(function* (
  driver: Driver,
  root: Folder,
  startedAt: number,
  currentCheckpointRef: CheckpointRef,
  combinedRef: CheckpointRef,
) {
  const git = (cwd: string, args: ReadonlyArray<string>, allowNonZeroExit = false) =>
    driver
      .execute({ operation, cwd, args, allowNonZeroExit })
      .pipe(Effect.map(({ stdout }) => stdout));
  const combineFolder = (folder: Folder) => {
    const attempt = (withHidden: boolean) =>
      combine(driver, folder, startedAt, currentCheckpointRef, withHidden);
    return attempt(true).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Trying again without the files that the turn hid from Git", cause).pipe(
          Effect.andThen(attempt(false)),
        ),
      ),
    );
  };
  const print = 'printf "%s\\0" "$displaypath"';
  const listed = yield* git(root.cwd, ["submodule", "foreach", "--quiet", "--recursive", print]);
  const submodules = listed.split("\0").filter((path) => path !== "" && !path.startsWith("../"));
  const { checkpointRef } = root;
  const targets = [{ cwd: root.cwd, commit: yield* combineFolder(root) }];
  let keeps = targets[0]!.commit !== null;
  for (const path of submodules) {
    const cwd = `${root.cwd}/${path}`;
    // Without a checkpoint there, the restore leaves the submodule alone.
    const revParse = ["rev-parse", "--verify", "--quiet", `${checkpointRef}^{commit}`];
    if ((yield* git(cwd, revParse, true)) === "") continue;
    const commit = yield* combineFolder({ cwd, checkpointRef }).pipe(
      // And so it does with one in which the files cannot be told apart.
      Effect.catch((cause) =>
        Effect.as(Effect.logWarning("A submodule stays as it is", { cwd, cause }), undefined),
      ),
    );
    if (commit !== null) keeps = true;
    if (commit !== undefined) targets.push({ cwd, commit });
  }
  if (!keeps) return false;
  // In the submodules too, where a server that was stopped can have left one.
  yield* driver.checkpoints.deleteCheckpointRefs({ cwd: root.cwd, checkpointRefs: [combinedRef] });
  const updateRef = ["-c", "core.hooksPath=/dev/null", "update-ref", combinedRef];
  for (const { cwd, commit } of targets) {
    yield* git(cwd, [...updateRef, commit ?? `${checkpointRef}^{commit}`]);
  }
  return true;
});

/**
 * A checkpoint is taken when a turn ends, so restoring it also undoes what was edited between
 * that and the next message. This restores what the turn found instead, when that was captured.
 * A file that no snapshot has as the turn found it stays unless the turn changed it as well.
 */
export const restoreBeforeTurn = Effect.fn("restoreBeforeTurn")(function* (
  driver: Driver,
  input: RestoreInput,
) {
  const { captureCheckpoint, restoreCheckpoint, deleteCheckpointRefs } = driver.checkpoints;
  const { cwd, excludePaths, beforeTurn } = input;
  if (beforeTurn === undefined) return yield* restoreCheckpoint(input);
  // It stays, for a rewind that is asked twice, until storage cleanup takes the thread's refs.
  const { runOrdinal } = beforeTurn;
  const start = turnStartRef(input.checkpointRef, runOrdinal ?? 0);
  const found =
    runOrdinal !== undefined &&
    (yield* driver.checkpoints
      .hasCheckpointRef({ cwd, checkpointRef: start })
      .pipe(
        Effect.catch((cause) =>
          Effect.as(Effect.logWarning("Could not look for the turn's start", cause), false),
        ),
      ));
  const checkpointRef = found ? start : input.checkpointRef;
  // Named so that the next rewind deletes it, should the server stop before this one does.
  const ref = CheckpointRef.make(
    input.checkpointRef.replace(/(?:ordinal\/)?\d*$/, "pre-rewind-before-turn"),
  );
  // By a name of its own, since the restore asks it what Git cannot read now, in submodules too.
  const { startedAt, currentCheckpointRef: current = CheckpointRef.make(`${ref}-now`) } =
    beforeTurn;
  return yield* Effect.gen(function* () {
    if (current !== beforeTurn.currentCheckpointRef) {
      const folder = { cwd, ...(excludePaths === undefined ? {} : { excludePaths }) };
      yield* captureCheckpoint({ ...folder, checkpointRef: current, anySize: true });
    }
    return yield* combineAll(driver, { ...input, checkpointRef }, startedAt, current, ref);
  }).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Could not find edits made before the turn", cause),
    ),
    Effect.orElseSucceed(() => false),
    Effect.flatMap((combined) =>
      restoreCheckpoint({
        ...input,
        unreadableIn: current,
        checkpointRef: combined ? ref : checkpointRef,
      }),
    ),
    Effect.ensuring(
      Effect.ignore(
        deleteCheckpointRefs({
          cwd,
          checkpointRefs: current === beforeTurn.currentCheckpointRef ? [ref] : [ref, current],
        }),
      ),
    ),
  );
});
