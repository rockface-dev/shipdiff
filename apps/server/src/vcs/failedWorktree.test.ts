import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "failed-worktree-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const branch = "feature/work";

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "failed-wt-" }));
  const repo = path.join(tmp, "repo");
  const git = (cwd: string, ...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "failed-worktree-test", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  yield* fs.makeDirectory(repo);
  yield* git(repo, "init", "-b", "main");
  yield* git(repo, "config", "user.email", "test@example.test");
  yield* git(repo, "config", "user.name", "Test");
  yield* fs.writeFileString(path.join(repo, "tracked.txt"), "as it was\n");
  yield* fs.writeFileString(path.join(repo, ".gitignore"), "node_modules/\n");
  yield* git(repo, "add", ".");
  yield* git(repo, "commit", "-m", "initial");
  const hook = path.join(repo, ".git", "hooks", "post-checkout");
  yield* fs.makeDirectory(path.dirname(hook), { recursive: true });
  const setHook = (script: string) =>
    fs.writeFileString(hook, `#!/bin/sh\n${script}\n`).pipe(Effect.andThen(fs.chmod(hook, 0o755)));
  const worktrees = path.join(tmp, "worktrees");
  const options = { worktreesDirectory: worktrees };
  const create = (input: { readonly path?: string; readonly refName?: string } = {}) =>
    driver.createWorktree(
      { cwd: repo, refName: "main", newRefName: branch, path: null, ...input },
      options,
    );
  /** The folders of every worktree but the project's own. */
  const listed = git(repo, "worktree", "list", "--porcelain").pipe(
    Effect.map((list) =>
      list
        .split("\n")
        .flatMap((line) => (line.startsWith("worktree ") ? [line.slice(9)] : []))
        .filter((folder) => folder !== repo),
    ),
  );
  const branches = git(repo, "branch", "--list", "--format=%(refname:short)", branch);
  return {
    fs,
    path,
    driver,
    tmp,
    repo,
    git,
    setHook,
    worktrees,
    options,
    create,
    listed,
    branches,
  };
});

it.live.each([
  { name: "nothing else", hook: "exit 1" },
  { name: "only ignored files", hook: "mkdir node_modules; echo x > node_modules/a; exit 1" },
  { name: "nothing else, from HEAD", hook: "exit 1", refName: "HEAD" },
  {
    name: "nothing else, while its base moved on",
    hook: 'git update-ref refs/heads/main "$(git commit-tree -p main -m other "main^{tree}")"; exit 1',
  },
])("removes the worktree of a failed hook that left $name", ({ hook, refName }) =>
  Effect.gen(function* () {
    const { fs, setHook, create, listed, branches, worktrees, path } = yield* fixture;
    yield* setHook(hook);
    const error = yield* Effect.flip(create(refName ? { refName } : {}));
    assert.include(error.message, "git worktree add failed");
    assert.deepEqual(yield* listed, []);
    assert.equal(yield* branches, "");
    assert.deepEqual(yield* fs.readDirectory(path.join(worktrees, "repo")), []);

    // The same name works again once the hook does.
    yield* setHook("exit 0");
    const { worktree } = yield* create();
    assert.deepEqual(yield* listed, [worktree.path]);
    assert.equal(yield* fs.readFileString(path.join(worktree.path, "tracked.txt")), "as it was\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live.each([
  { name: "a new file", hook: "echo mine > notes.txt; exit 1", file: "notes.txt" },
  { name: "a changed file", hook: "echo mine > tracked.txt; exit 1", file: "tracked.txt" },
  {
    name: "a commit",
    hook: "echo mine > notes.txt; git add notes.txt; git commit -m mine; exit 1",
    file: "notes.txt",
  },
  {
    name: "a commit, from HEAD",
    hook: "echo mine > notes.txt; git add notes.txt; git commit -m mine; exit 1",
    file: "notes.txt",
    refName: "HEAD",
  },
  {
    name: "another branch",
    // The switch runs the hook again.
    hook: '[ "$(git branch --show-current)" = other ] && exit 0; git switch -q -c other; exit 1',
  },
])("keeps the worktree of a failed hook that left $name", ({ hook, file, refName }) =>
  Effect.gen(function* () {
    const { fs, path, setHook, create, listed, git } = yield* fixture;
    yield* setHook(hook);
    yield* Effect.flip(create(refName ? { refName } : {}));
    const [folder, ...more] = yield* listed;
    assert.deepEqual(more, []);
    assert.isDefined(folder);
    if (file) assert.equal(yield* fs.readFileString(path.join(folder!, file)), "mine\n");
    assert.notInclude(yield* git(folder!, "worktree", "list", "--porcelain"), "locked");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("keeps a folder that the caller named, who goes on in it", () =>
  Effect.gen(function* () {
    const { path, tmp, setHook, create, listed, git } = yield* fixture;
    yield* setHook("exit 1");
    const named = path.join(tmp, "named");
    yield* Effect.flip(create({ path: named }));
    assert.deepEqual(yield* listed, [named]);
    assert.equal(yield* git(named, "branch", "--show-current"), branch);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("removes the worktree that was made while the message was typed", () =>
  Effect.gen(function* () {
    const { repo, driver, options, setHook, create, listed, branches } = yield* fixture;
    yield* setHook("exit 1");
    const ready = yield* Deferred.make<string>();
    const early = yield* driver
      .createWorktree(
        { cwd: repo, refName: "main", path: null, ahead: true },
        {
          ...options,
          progress: { onWorktreeClaimed: (folder) => Deferred.succeed(ready, folder) },
        },
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(ready);
    yield* Effect.flip(create());
    // It ends by itself only when its worktree was taken.
    yield* Fiber.join(early);
    assert.deepEqual(yield* listed, []);
    assert.equal(yield* branches, "");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("keeps a commit that is made after the look for commits", () =>
  Effect.gen(function* () {
    const { fs, path, tmp, repo, git, setHook, create, listed, branches } = yield* fixture;
    // Git asks this program for changed files when it looks whether the folder is clean, after it
    // asked for the project's own.
    const armed = path.join(tmp, "armed");
    const person = path.join(tmp, "person");
    yield* fs.writeFileString(
      person,
      `#!/bin/sh\n[ -e "${armed}" ] && [ "$(pwd -P)" != "${repo}" ] || exit 1\nrm "${armed}"\ngit update-ref HEAD "$(git commit-tree -p HEAD -m mine "HEAD^{tree}")"\nexit 1\n`,
    );
    yield* fs.chmod(person, 0o755);
    yield* git(repo, "config", "core.fsmonitor", person);
    yield* setHook(`touch "${armed}"; exit 1`);
    yield* Effect.flip(create());
    assert.isFalse(yield* fs.exists(armed));
    assert.deepEqual(yield* listed, []);
    assert.equal(yield* branches, branch);
    assert.equal(yield* git(repo, "log", "-1", "--format=%s", branch), "mine");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("keeps the branch with a commit when the folder stands on another one", () =>
  Effect.gen(function* () {
    const { repo, git, setHook, create, listed } = yield* fixture;
    // The switch runs the hook again.
    yield* setHook(
      '[ "$(git branch --show-current)" = other ] && exit 0; git commit --allow-empty -m mine; git switch -q -c other main; exit 1',
    );
    yield* Effect.flip(create());
    assert.lengthOf(yield* listed, 1);
    assert.equal(yield* git(repo, "log", "-1", "--format=%s", branch), "mine");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("deletes the branch when Git could not make the folder", () =>
  Effect.gen(function* () {
    const { fs, repo, driver, worktrees, branches } = yield* fixture;
    yield* fs.writeFileString(worktrees, "a file");
    yield* Effect.flip(
      driver.createWorktree(
        { cwd: repo, refName: "main", newRefName: branch, path: null },
        { worktreesDirectory: worktrees },
      ),
    );
    assert.equal(yield* branches, "");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("deletes the branch of a cancelled attempt", () =>
  Effect.gen(function* () {
    const { repo, driver, options, setHook, listed, branches } = yield* fixture;
    // Read as a line of Git's own progress, so the cancel comes while the hook runs.
    yield* setHook('echo "Updating files: 100% (77/77)" >&2; exec sleep 60');
    const running = yield* Deferred.make<void>();
    const attempt = yield* driver
      .createWorktree(
        { cwd: repo, refName: "main", newRefName: branch, path: null },
        {
          ...options,
          progress: {
            onCheckoutProgress: ({ total }) =>
              total === 77 ? Deferred.succeed(running, undefined) : Effect.void,
          },
        },
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(running);
    yield* Fiber.interrupt(attempt);
    assert.deepEqual(yield* listed, []);
    assert.equal(yield* branches, "");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
