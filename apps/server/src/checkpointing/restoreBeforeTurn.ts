// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no time of the last change.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { VcsCheckpointStorageError } from "@t3tools/contracts/vcs";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  type DecidedSubmodule,
  type DecidedSubmodules,
  isRepositoryAt,
} from "../vcs/decidedSubmodules.ts";
import { isEnvFile } from "../vcs/restoreKeepsEnv.ts";
import { readSkipped, skippedTrailers } from "../vcs/restoreKeepsUnreadable.ts";
import * as VcsDriver from "../vcs/VcsDriver.ts";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import { changedOnlyByCommits } from "./commitsSinceTurn.ts";
import { isAnyMadeOutsideTurns, type TurnTime } from "./madeOutsideTurns.ts";
import { turnStartRef } from "./turnStart.ts";

/** A folder that is back, and its submodules that came back with it. */
export interface RestoredFolder {
  readonly driver: VcsDriver.VcsDriver["Service"];
  readonly cwd: string;
  readonly excludePaths?: ReadonlyArray<string> | undefined;
  readonly submodules: ReadonlyArray<string>;
}

export interface BeforeTurn {
  /** When the first turn that goes started, in epoch milliseconds. */
  readonly startedAt: number;
  /** That turn's run: the folder may have been kept as it found it. */
  readonly runOrdinal?: number;
  /** Every run that goes and started. */
  readonly runOrdinals?: ReadonlyArray<number>;
  /** When each turn ran, also one that an earlier rewind discarded. */
  readonly turns?: ReadonlyArray<TurnTime>;
  /** The folder as it is now. Without one, it is captured here. */
  readonly currentCheckpointRef?: CheckpointRef;
  /** Told of each folder once it is back. */
  readonly onRestored?: (folder: RestoredFolder) => void;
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
    readonly providerTurns: ReadonlyArray<
      Started & Pick<Run, "completedAt"> & { readonly runAttemptId: string | null }
    >;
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
  const runOrdinals = runs
    .filter(
      (one) =>
        one.startedAt !== null || turns.some((turn) => turn.runAttemptId === one.activeAttemptId),
    )
    .map((run) => run.ordinal);
  const [runOrdinal] = runOrdinals;
  const turnTimes = providerTurns.flatMap(({ startedAt: from, completedAt }): Array<TurnTime> => {
    if (from === null) return [];
    // One without an end is over as well, and nobody knows since when.
    const [start, end] = [from, completedAt ?? from].map(DateTime.toEpochMillis);
    return [{ from: start!, to: end! }];
  });
  return {
    startedAt,
    runOrdinals,
    turns: turnTimes,
    ...(runOrdinal === undefined ? {} : { runOrdinal }),
  };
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

export const foldersAbove = (path: string) =>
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
  readFrom: number,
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
    if (changedAt(info) > readFrom) return true;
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
  { runOrdinals = [], turns, ...beforeTurn }: BeforeTurn,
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
  // Git reads the files before that time. What was saved while it did is no older than the checkpoint,
  // which can still have the text from before.
  const readFrom = Number(/^T3-Captured-From: (\d+)$/m.exec(checkpoint)?.[1] ?? capturedAt);
  // The turn waits for the snapshot of its start: what was saved while Git read that is not the turn's.
  const startedAt = checkpointRef.endsWith("-start")
    ? Math.max(beforeTurn.startedAt, capturedAt)
    : beforeTurn.startedAt;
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
    lookAt(new Set(all.flatMap(({ path }) => [path, ...foldersAbove(path)]))).pipe(
      Effect.map((found) => {
        // What a path leads to through a link is not in this folder, and Git takes none of it.
        const isBehindLink = (path: string) =>
          foldersAbove(path).some((folder) => found.get(folder)?.isSymbolicLink());
        return new Map([...found].map(([path, info]) => [path, isBehindLink(path) ? null : info]));
      }),
    );
  const stats = yield* lookAtAll(entries);
  let kept = untouchedByTurn(entries, stats, readFrom, startedAt);
  const head = parents[0];
  const committed = yield* changedOnlyByCommits({ git, checkpointRef, head, runOrdinals });
  const untouched = new Set(kept);
  // Not a submodule, which has commits of its own.
  const isFolder = ({ path, mode }: Entry) =>
    mode === "160000" || stats.get(path)?.isDirectory() === true;
  kept = entries.filter(
    (entry) => untouched.has(entry) || (committed.has(entry.path) && !isFolder(entry)),
  );
  const isIgnoreFile = ({ path }: Pick<Entry, "path">) => /(?:^|\/)\.gitignore$/i.test(path);
  // As they are now. One that is gone stays gone too, since its exceptions could show what another
  // hides, but it comes back with its folder.
  const turnsRules = entries.filter((entry) => {
    const folder = foldersAbove(entry.path).at(-1);
    const isInPlace = folder === undefined || stats.get(folder)?.isDirectory() === true;
    return isIgnoreFile(entry) && !kept.includes(entry) && isInPlace;
  });
  // Also when what they hide cannot be listed.
  let rulesStay = !withHidden;
  const before = entries.filter(({ blobBefore }) => isListed(blobBefore));
  const inSnapshot = new Set(before.map(({ path }) => path));
  const isTheirs = (paths: ReadonlyArray<string>) =>
    turns === undefined
      ? Effect.succeed(false)
      : isAnyMadeOutsideTurns(topLevel, paths, startedAt, turns, inSnapshot);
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
    // The newer ones as well, to know whose they are.
    const asked = turns === undefined ? older : Array.from(new Set([...older, ...hidden]));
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
        const stdin = asked
          .map((path) =>
            line({ path: probed(path), mode: "100644", blob: blob.replace(/./g, "1") }),
          )
          .join("");
        yield* git(["update-index", "-z", "--index-info"], { env: probe, stdin });
        const ignored = ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"];
        return yield* git([`--work-tree=${directory}/rules`, ...ignored], { env: probe });
      }),
    ).pipe(Effect.map((paths) => new Set(paths.split("\0"))));
    const isShown = (path: string) => !stillHidden.has(probed(path));
    rulesStay = yield* isTheirs(hidden.filter(isShown));
    const exposed = rulesStay ? [] : older.filter(isShown);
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
    kept = kept.concat(untouchedByTurn(unseen, unseenStats, readFrom, startedAt));
  }
  if (rulesStay) kept = kept.concat(turnsRules);
  // A file that Git does not list is ignored now, or has the name of a listed one but for case.
  const inode = ({ path }: Entry) => `${stats.get(path)?.dev}:${stats.get(path)?.ino}`;
  const listed = new Set(entries.filter(({ blob }) => isListed(blob)).map(inode));
  // The turn took it away, and the user made it anew where Git ignores it. No snapshot has that one,
  // so the restore leaves it alone, like what Git cannot read.
  const madeAnew = yield* Effect.filter(
    before.filter(
      (entry) =>
        !isListed(entry.blob) &&
        stats.get(entry.path)?.isDirectory() === false &&
        !listed.has(inode(entry)),
    ),
    ({ path }) => isTheirs([path]),
  );
  if (kept.length + madeAnew.length === 0) return null;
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
  const linked = Array.from((yield* lookAt(linkable)).values()).some(
    (info) =>
      info?.isSymbolicLink() && info.birthtimeMs >= capturedAt && info.birthtimeMs < startedAt,
  );
  if (linked) {
    kept = rulesStay ? turnsRules : [];
    if (kept.length + madeAnew.length === 0) return null;
  }
  const fromDisk = (entry: Entry) =>
    // A commit deleted it, or put a link where its folder was.
    stats.get(entry.path) !== null &&
    !isListed(entry.blob) &&
    !(isListed(entry.blobBefore) && listed.has(inode(entry)));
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
  const skipped = skippedTrailers([
    ...readSkipped(`${checkpoint}\n${current}`),
    ...madeAnew.map(({ path }) => path.slice(prefix.length)),
  ]);
  // A link is taken away first only when it is newer than that time.
  const time = linked ? capturedAt : startedAt;
  const message = `t3 checkpoint before turn\n\nT3-Captured-At: ${time}${skipped}`;
  const commit = yield* git(
    ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-F", "-"],
    { env: identity, stdin: message },
  );
  return commit;
});

/** The submodules right below a folder: the ones Git lists, and those of the checkpoint now gone. */
const findSubmodules = Effect.fnUntraced(function* (
  driver: Driver,
  { cwd, checkpointRef }: Folder,
) {
  const list = (args: ReadonlyArray<string>) =>
    driver
      .execute({
        operation,
        cwd,
        args,
        maxOutputBytes: VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES,
        outputMode: "error",
      })
      .pipe(
        Effect.map(({ stdout }) => stdout.split("\0").filter(Boolean)),
        Effect.catch((cause) =>
          Effect.logWarning("The submodules stay as they are", { cwd, cause }).pipe(
            Effect.as<Array<string>>([]),
          ),
        ),
      );
  const recorded = (yield* list(["ls-tree", "-r", "-d", "-z", checkpointRef]))
    .filter((entry) => entry.startsWith("160000 "))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
  // One that still has a repository somewhere in it was not looked at, and stays as it is.
  const gone = yield* Effect.filter(recorded, (entry) =>
    Effect.map(isRepositoryAt(cwd, NodePath.normalize(entry), true), (isThere) => !isThere),
  );
  // Git lists none when it refuses one: a clone or a worktree that `git add` took in, which has no
  // name in .gitmodules, or a link. That one may be no part of the folder, so all are left alone.
  const print = 'printf "%s\\0" "$displaypath"';
  const listed = yield* list(["submodule", "foreach", "--quiet", print]);
  const passedOver = recorded.filter((entry) => !gone.includes(entry) && !listed.includes(entry));
  if (passedOver.length > 0) {
    yield* Effect.logWarning("Not listed by Git, so they stay as they are", { cwd, passedOver });
  }
  const inPlace = (entry: string) => NodePath.join(cwd, entry);
  return {
    here: listed.filter((entry) => !entry.startsWith("../") && !gone.includes(entry)).map(inPlace),
    gone: gone.map(inPlace),
  };
});

/**
 * What the folder and each of its submodules go back to, which have checkpoints of their own under
 * the same names. Decided before anything is written, since the restore of the folder changes which
 * submodules Git lists. One that is not looked at here, or cannot be told apart, is left alone.
 */
const combineAll = Effect.fn("restoreBeforeTurn.combineAll")(function* (
  driver: Driver,
  root: Folder,
  beforeTurn: BeforeTurn,
  currentCheckpointRef: CheckpointRef,
  combinedRef: CheckpointRef,
) {
  const { checkpointRef } = root;
  const submodules = new Map<string, DecidedSubmodule>();
  const found: Array<{ readonly cwd: string; readonly commit: string | null }> = [];
  const folders = [root];
  for (const folder of folders) {
    const { cwd } = folder;
    const attempt = (withHidden: boolean) =>
      combine(driver, folder, beforeTurn, currentCheckpointRef, withHidden);
    const commit = yield* attempt(true).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Trying again without the files that the turn hid from Git", cause).pipe(
          Effect.andThen(attempt(false)),
        ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Could not find edits made before the turn", { cwd, cause }).pipe(
          Effect.as(folder === root ? null : undefined),
        ),
      ),
    );
    if (commit === undefined) continue;
    found.push({ cwd, commit });
    const { here, gone } = yield* findSubmodules(driver, folder);
    folders.push(...here.map((cwd) => ({ cwd, checkpointRef })));
    for (const cwd of gone) {
      const args = ["rev-parse", "--verify", "--quiet", `${combinedRef}^{commit}`];
      // When the turn had moved it, both paths have one Git folder, with what was found just now.
      const whenBack = driver
        .execute({ operation, cwd, args, allowNonZeroExit: true })
        .pipe(
          Effect.map(({ stdout }) =>
            found.some(({ commit }) => commit === stdout.trim()) ? combinedRef : checkpointRef,
          ),
        );
      submodules.set(cwd, { checkpointRef, whenBack });
    }
  }
  const keeps = found.some(({ commit }) => commit !== null);
  const target = keeps ? combinedRef : checkpointRef;
  for (const { cwd } of found.slice(1)) {
    submodules.set(cwd, { checkpointRef: target });
  }
  for (const { cwd, commit } of keeps ? found.toReversed() : []) {
    const oid = commit ?? `${checkpointRef}^{commit}`;
    const args = ["-c", "core.hooksPath=/dev/null", "update-ref", combinedRef, oid];
    yield* driver.execute({ operation, cwd, args }).pipe(
      Effect.catchIf(
        () => cwd !== root.cwd,
        (cause) => {
          submodules.delete(cwd);
          return Effect.logWarning("A submodule stays as it is", { cwd, cause });
        },
      ),
    );
  }
  return { checkpointRef: target, submodules };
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
  const { currentCheckpointRef: current = CheckpointRef.make(`${ref}-now`) } = beforeTurn;
  const none: DecidedSubmodules = new Map();
  const temporary = current === beforeTurn.currentCheckpointRef ? [ref] : [ref, current];
  const cleanUp = (folder: string) =>
    Effect.ignore(deleteCheckpointRefs({ cwd: folder, checkpointRefs: temporary }));
  return yield* Effect.gen(function* () {
    if (current !== beforeTurn.currentCheckpointRef) {
      const folder = { cwd, ...(excludePaths === undefined ? {} : { excludePaths }) };
      yield* captureCheckpoint({ ...folder, checkpointRef: current, anySize: true });
    }
    return yield* combineAll(driver, { ...input, checkpointRef }, beforeTurn, current, ref);
  }).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Could not find edits made before the turn", cause),
    ),
    Effect.orElseSucceed(() => ({ checkpointRef, submodules: none })),
    Effect.flatMap((target) =>
      restoreCheckpoint({ ...input, unreadableIn: current, ...target }).pipe(
        // Git may not list them from the folder any more.
        Effect.ensuring(Effect.forEach(target.submodules.keys(), cleanUp, { discard: true })),
        Effect.tap(() => {
          const submodules = Array.from(target.submodules.keys());
          return Effect.sync(() =>
            beforeTurn.onRestored?.({ driver, cwd, excludePaths, submodules }),
          );
        }),
      ),
    ),
    Effect.ensuring(cleanUp(cwd)),
  );
});
