import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const git = Effect.fn(function* (cwd: string, ...args: ReadonlyArray<string>) {
  const config = [
    "user.name=t",
    "user.email=t@example.com",
    "protocol.file.allow=always",
    "init.defaultBranch=main",
    "commit.gpgSign=false",
  ].flatMap((entry) => ["-c", entry]);
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const result = yield* vcsProcess.run({
    operation: "worktreeOnlyCommits.test",
    command: "git",
    args: [...config, ...args],
    cwd,
  });
  return result.stdout.trim();
});

const commit = (cwd: string, message = "work") =>
  git(cwd, "commit", "--quiet", "--allow-empty", "-m", message);

const commitsOf = Effect.fn(function* (cwd: string) {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  return (yield* entries.listIgnoredFiles({ cwd, withCommits: true })).commits;
});

/** A worktree with the submodule `libs/lib`, at a tag that is on no branch, and `inner` in that. */
const makeWorktree = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-worktree-commits-" }),
  );
  const [inner, lib, app, worktree] = ["inner", "lib", "app", "worktree"].map((name) =>
    path.join(root, name),
  ) as [string, string, string, string];
  for (const repository of [inner, lib, app]) {
    yield* git(root, "init", "--quiet", repository);
    yield* commit(repository);
  }
  yield* git(lib, "submodule", "--quiet", "add", inner, "inner");
  yield* git(lib, "checkout", "--quiet", "--detach");
  yield* commit(lib, "release");
  yield* git(lib, "tag", "v1");
  yield* git(lib, "checkout", "--quiet", "main");
  yield* git(app, "submodule", "--quiet", "add", lib, "libs/lib");
  yield* git(path.join(app, "libs/lib"), "checkout", "--quiet", "v1");
  yield* git(app, "add", ".");
  yield* commit(app);
  yield* git(app, "worktree", "add", "--quiet", "-b", "work", worktree);
  yield* git(worktree, "submodule", "--quiet", "update", "--init", "--recursive");
  return { app, lib, worktree, submodule: path.join(worktree, "libs/lib") };
});

it.layer(
  WorkspaceEntries.layer.pipe(
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(NodeServices.layer),
  ),
  { excludeTestServices: true },
)("worktreeOnlyCommits", (it) => {
  it.effect("counts commits on no branch, until a branch or tag holds them", () =>
    Effect.gen(function* () {
      const { worktree } = yield* makeWorktree;
      yield* commit(worktree);
      expect(yield* commitsOf(worktree)).toEqual({ onNoBranch: 0, submodules: [] });
      yield* git(worktree, "checkout", "--quiet", "--detach");
      expect(yield* commitsOf(worktree)).toEqual({ onNoBranch: 0, submodules: [] });
      yield* commit(worktree);
      yield* commit(worktree);
      // The program's own snapshots go with the thread, so they hold nothing.
      yield* git(worktree, "update-ref", "refs/t3/snapshot", "HEAD");
      expect(yield* commitsOf(worktree)).toEqual({ onNoBranch: 2, submodules: [] });
      yield* git(worktree, "tag", "kept");
      expect(yield* commitsOf(worktree)).toEqual({ onNoBranch: 0, submodules: [] });
      yield* git(worktree, "checkout", "--quiet", "--orphan", "empty");
      expect(yield* commitsOf(worktree)).toEqual({ onNoBranch: 0, submodules: [] });
    }),
  );

  it.effect("names a submodule until its commits are pushed, also when the project has them", () =>
    Effect.gen(function* () {
      const { worktree, submodule } = yield* makeWorktree;
      const path = yield* Path.Path;
      yield* git(submodule, "checkout", "--quiet", "-b", "feature");
      yield* commit(submodule);
      yield* git(worktree, "add", "libs/lib");
      yield* commit(worktree);
      expect(yield* git(worktree, "status", "--porcelain")).toBe("");
      const lost = { onNoBranch: 0, submodules: [{ name: "libs/lib", count: 1 }] };
      expect(yield* commitsOf(worktree)).toEqual(lost);
      yield* git(submodule, "checkout", "--quiet", "v1");
      expect(yield* commitsOf(worktree)).toEqual(lost);

      const inner = path.join(submodule, "inner");
      yield* commit(inner);
      expect((yield* commitsOf(worktree))?.submodules).toContainEqual({
        name: "libs/lib/inner",
        count: 1,
      });
      yield* git(inner, "push", "--quiet", "origin", "HEAD:refs/heads/feature");
      yield* git(submodule, "push", "--quiet", "origin", "feature");
      expect(yield* commitsOf(worktree)).toEqual({ onNoBranch: 0, submodules: [] });
    }),
  );

  it.effect("finds the commits of a submodule that is no longer checked out", () =>
    Effect.gen(function* () {
      const { worktree, submodule } = yield* makeWorktree;
      yield* commit(submodule);
      yield* git(worktree, "submodule", "--quiet", "deinit", "--force", "--all");
      expect((yield* commitsOf(worktree))?.submodules).toEqual([{ name: "libs/lib", count: 1 }]);
    }),
  );

  it.effect("finds the commits of a clone that was added as a submodule", () =>
    Effect.gen(function* () {
      const { lib, worktree } = yield* makeWorktree;
      const path = yield* Path.Path;
      yield* git(worktree, "clone", "--quiet", lib, "by hand");
      yield* git(worktree, "add", "by hand");
      yield* commit(worktree);
      expect(yield* commitsOf(worktree)).toEqual({ onNoBranch: 0, submodules: [] });
      yield* commit(path.join(worktree, "by hand"));
      yield* git(worktree, "add", "by hand");
      yield* commit(worktree);
      expect(yield* commitsOf(worktree)).toEqual({
        onNoBranch: 0,
        submodules: [{ name: "by hand", count: 1 }],
      });

      // Three different pins, as a merge conflict leaves them, are still one submodule.
      yield* commit(path.join(worktree, "by hand"));
      yield* git(worktree, "add", "by hand");
      yield* commit(worktree);
      yield* git(worktree, "read-tree", "-m", "HEAD~1", "HEAD", "HEAD~2");
      expect((yield* git(worktree, "ls-files", "--unmerged")).split("\n")).toHaveLength(3);
      expect((yield* commitsOf(worktree))?.submodules).toEqual([{ name: "by hand", count: 2 }]);
    }),
  );

  it.effect("finds the commits of a clone added in a submodule, and of one added in that", () =>
    Effect.gen(function* () {
      const { lib, worktree, submodule } = yield* makeWorktree;
      const path = yield* Path.Path;
      const extra = path.join(submodule, "extra");
      yield* git(submodule, "checkout", "--quiet", "-b", "feature");
      yield* git(submodule, "clone", "--quiet", lib, "extra");
      yield* git(extra, "clone", "--quiet", lib, "deep");
      yield* commit(path.join(extra, "deep"));
      yield* git(extra, "add", "deep");
      yield* commit(extra);
      yield* git(submodule, "add", "extra");
      yield* commit(submodule);
      yield* git(submodule, "push", "--quiet", "origin", "feature");
      yield* git(worktree, "add", "libs/lib");
      yield* commit(worktree);
      expect(yield* git(worktree, "status", "--porcelain")).toBe("");
      expect((yield* commitsOf(worktree))?.submodules).toEqual([
        { name: "libs/lib/extra", count: 1 },
        { name: "libs/lib/extra/deep", count: 1 },
      ]);
    }),
  );

  it.effect("adds nothing for a submodule that is not initialized or was fetched by its hash", () =>
    Effect.gen(function* () {
      const { app, lib } = yield* makeWorktree;
      const path = yield* Path.Path;
      const other = path.join(path.dirname(app), "other");
      yield* git(app, "worktree", "add", "--quiet", "-b", "other", other);
      expect(yield* commitsOf(other)).toEqual({ onNoBranch: 0, submodules: [] });
      yield* git(other, "config", "submodule.libs/lib.url", `file://${lib}`);
      yield* git(other, "submodule", "--quiet", "update", "--init", "--depth", "1");
      expect(yield* commitsOf(other)).toEqual({ onNoBranch: 0, submodules: [] });
    }),
  );

  it.effect("gives no answer when a submodule cannot be read, rather than none", () =>
    Effect.gen(function* () {
      const { worktree } = yield* makeWorktree;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const gitDir = yield* git(worktree, "rev-parse", "--absolute-git-dir");
      yield* fileSystem.writeFileString(path.join(gitDir, "modules/libs/lib/HEAD"), "broken");
      expect(yield* commitsOf(worktree)).toBeUndefined();
    }),
  );
});
