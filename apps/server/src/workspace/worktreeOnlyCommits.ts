// oxlint-disable effecttsgo/node-builtin-import -- listing needs Dirents, which tell a link from a folder
import * as NodeFSP from "node:fs/promises";

import {
  WORKTREE_COMMITS_COUNT_LIMIT,
  type ProjectWorktreeOnlyCommits,
} from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type * as VcsProcess from "../vcs/VcsProcess.ts";

/** The window waits three seconds for this and all else it names. */
const ANSWER_WITHIN = "2 seconds";
const INDEX_LIST_MAX_BYTES = 64 * 1024 * 1024;

const unlessMissing = <A>(read: Promise<A>, missing: A) =>
  read.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return missing;
    throw error;
  });

const readCommits = Effect.fn("worktreeOnlyCommits")(function* (
  cwd: string,
  vcsProcess: VcsProcess.VcsProcess["Service"],
) {
  const path = yield* Path.Path;
  const git = (args: ReadonlyArray<string>, maxOutputBytes?: number) =>
    vcsProcess
      .run({
        operation: "worktreeOnlyCommits",
        command: "git",
        args: ["-c", "core.fsmonitor=false", ...args],
        cwd,
        // A cut-off answer would look like a whole one.
        outputMode: "error",
        ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
      })
      .pipe(Effect.map((result) => result.stdout));
  const count = (repository: ReadonlyArray<string>, commits: ReadonlyArray<string>) =>
    git([
      ...repository,
      "rev-list",
      "--count",
      `--max-count=${WORKTREE_COMMITS_COUNT_LIMIT}`,
      ...commits,
    ]).pipe(Effect.map(Number));

  const repositories: Array<{ readonly name: string; readonly gitDir: string }> = [];
  // `modules` holds a folder per submodule name, which can have slashes. Reading it also finds a
  // submodule that is not checked out now.
  const collect = async (folder: string, prefix: string): Promise<void> => {
    for (const entry of await unlessMissing(NodeFSP.readdir(folder, { withFileTypes: true }), [])) {
      if (!entry.isDirectory()) continue;
      const gitDir = path.join(folder, entry.name);
      const name = prefix + entry.name;
      if (await unlessMissing(NodeFSP.lstat(path.join(gitDir, "HEAD")), null)) {
        repositories.push({ name, gitDir });
        await collect(path.join(gitDir, "modules"), `${name}/`);
      } else await collect(gitDir, `${name}/`);
    }
  };
  const adminDir = (yield* git(["rev-parse", "--absolute-git-dir"])).replace(/\r?\n$/, "");
  let checkouts = [{ folder: cwd, prefix: "", repository: new Array<string>() }];
  const collectAll = async (indexes: ReadonlyArray<string>) => {
    const parents = checkouts;
    checkouts = [];
    if (parents[0]?.folder === cwd) await collect(path.join(adminDir, "modules"), "");
    for (const [i, { folder, prefix }] of parents.entries()) {
      const gitlinks = indexes[i]!.split("\0").filter((entry) => entry.startsWith("160000 "));
      // A merge conflict lists a path up to three times.
      for (const file of new Set(gitlinks.map((entry) => entry.slice(entry.indexOf("\t") + 1)))) {
        const checkout = path.join(folder, file);
        const gitDir = path.join(checkout, ".git");
        const found = await unlessMissing(NodeFSP.lstat(gitDir), null);
        if (!found) continue;
        const name = prefix + file;
        const repository = [`--git-dir=${gitDir}`, `--work-tree=${cwd}`];
        checkouts.push({ folder: checkout, prefix: `${name}/`, repository });
        // `git add` of a clone makes a submodule that keeps its repository in its own folder.
        if (!found.isDirectory()) continue;
        repositories.push({ name, gitDir });
        await collect(path.join(gitDir, "modules"), `${name}/`);
      }
    }
  };
  // Down from the worktree, because a clone can be in a submodule or in another clone.
  while (checkouts.length > 0) {
    const indexes = yield* Effect.forEach(
      checkouts,
      ({ repository }) => git([...repository, "ls-files", "--stage", "-z"], INDEX_LIST_MAX_BYTES),
      { concurrency: 4 },
    );
    const collected = yield* Effect.promise(() =>
      collectAll(indexes).then(
        () => true,
        () => false,
      ),
    );
    if (!collected) return undefined;
  }

  const submodules = yield* Effect.forEach(
    repositories,
    Effect.fnUntraced(function* ({ name, gitDir }) {
      // Its `core.worktree` can name a folder that is gone, and Git would stop there.
      const repository = [`--git-dir=${gitDir}`, `--work-tree=${cwd}`];
      // What the clone and its first checkout brought came from elsewhere, though a commit pinned
      // by a tag or fetched by its hash is on no remote-tracking branch.
      const log = yield* git([
        ...repository,
        "reflog",
        "show",
        "--no-show-signature",
        "--format=%H %gs",
        "HEAD",
        "--",
      ]).pipe(Effect.orElseSucceed(() => ""));
      const oldest = log.trimEnd().split("\n").slice(-2);
      const brought = / clone: /.test(oldest.at(-1) ?? "")
        ? oldest.filter((line) => /^\S+ (?:clone|checkout): /.test(line))
        : [];
      return {
        name,
        count: yield* count(repository, [
          // Checkpoints are the program's own. A fetched tag can be on no branch either.
          "--exclude=refs/t3/*",
          "--exclude=refs/tags/*",
          "--all",
          "--not",
          "--remotes",
          ...brought.map((line) => line.slice(0, line.indexOf(" "))),
        ]),
      };
    }),
    { concurrency: 4 },
  );
  return {
    // Not `--all`, which has HEAD itself in it. An unborn HEAD holds nothing.
    onNoBranch: yield* count(
      [],
      ["--ignore-missing", "HEAD", "--not", "--branches", "--tags", "--remotes"],
    ),
    submodules: submodules.filter((submodule) => submodule.count > 0),
  } satisfies ProjectWorktreeOnlyCommits;
});

/**
 * Commits that go with a linked worktree: on its detached HEAD, and in its submodules, whose
 * repositories Git keeps in the worktree's own data. Undefined when any of it could not be read.
 */
export const worktreeOnlyCommits = (cwd: string, vcsProcess: VcsProcess.VcsProcess["Service"]) =>
  readCommits(cwd, vcsProcess).pipe(
    Effect.timeoutOption(ANSWER_WITHIN),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );
