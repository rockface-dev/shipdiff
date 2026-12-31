import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "./TaskFolders.ts";
import {
  approveLayoutCommands,
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "./TaskFolders.testkit.ts";

const layerFor = (state: TaskFoldersTestState) =>
  layerTaskFoldersWithGit(state).pipe(
    Layer.provideMerge(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "rolled-back-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

/** A plain folder that holds the repositories `api` and `web`, and a try to set up both. */
const fixture = Effect.fnUntraced(function* (state: TaskFoldersTestState) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "rolled-back-" }));
  const git = (cwd: string, ...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "rolled-back-test", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  const repository = Effect.fnUntraced(function* (name: string) {
    const folder = path.join(tmp, "shop", name);
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* git(folder, "init", "-b", "main");
    yield* git(folder, "config", "user.email", "test@example.test");
    yield* git(folder, "config", "user.name", "Test");
    yield* git(folder, "commit", "--allow-empty", "-m", "initial");
    return folder;
  });
  const [api, web] = [yield* repository("api"), yield* repository("web")];
  state.workspaceRoot = path.join(tmp, "shop");
  state.trackedFolders = [
    { path: api, name: "api" },
    { path: web, name: "web" },
  ];
  const taskFolders = yield* TaskFolders.TaskFolders;
  const attempt = Effect.fnUntraced(function* (onReady?: (name: string) => Effect.Effect<void>) {
    // Named, so neither may be left out.
    const plan = yield* taskFolders.plan({
      projectId,
      repositories: [{ path: api }, { path: web }],
    });
    return yield* taskFolders.create({
      plan: plan!,
      branch: "feature",
      projectStart: { refName: "main", baseRefName: "main" },
      startFromOrigin: false,
      projectCommands: "permitted",
      ...(onReady && { onRepository: ({ name }) => onReady(name) }),
    });
  });
  const branches = (cwd: string) => git(cwd, "branch", "--format=%(refname:short) %(subject)");
  /** The folders of every worktree but the repository's own. */
  const worktrees = (cwd: string) =>
    git(cwd, "worktree", "list", "--porcelain").pipe(
      Effect.map((list) =>
        list
          .split("\n")
          .flatMap((line) => (line.startsWith("worktree ") ? [line.slice(9)] : []))
          .filter((folder) => folder !== cwd),
      ),
    );
  return { fs, path, git, api, web, attempt, branches, worktrees };
});

const withState = <A, E, R>(test: (state: TaskFoldersTestState) => Effect.Effect<A, E, R>) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  return test(state).pipe(Effect.provide(layerFor(state)), Effect.scoped);
};

it.live.each([
  { name: "keeps a commit made in a ready repository", commits: true },
  { name: "leaves no branch of a ready repository without one", commits: false },
])("$name when a later repository fails", ({ commits }) =>
  withState((state) =>
    Effect.gen(function* () {
      const { fs, path, git, api, web, attempt, branches, worktrees } = yield* fixture(state);
      // Git keeps its worktrees in a folder of this name, so none can be added here.
      yield* fs.writeFileString(path.join(web, ".git", "worktrees"), "");
      const ready = yield* Deferred.make<void>();
      state.onCreateWorktree = (cwd) =>
        cwd === api
          ? Effect.void
          : Effect.gen(function* () {
              yield* Deferred.await(ready);
              const [folder] = yield* worktrees(api);
              if (commits) yield* git(folder!, "commit", "--allow-empty", "-m", "mine");
            }).pipe(Effect.orDie);

      yield* Effect.flip(
        attempt((name) => (name === "api" ? Deferred.succeed(ready, undefined) : Effect.void)),
      );

      assert.deepEqual(yield* worktrees(api), []);
      assert.equal(yield* branches(api), commits ? "feature mine\nmain initial" : "main initial");
      assert.equal(yield* branches(web), "main initial");
    }),
  ),
);

it.live("keeps a commit on a branch that the project's own layout command made", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fs, path, api, web, attempt, branches, worktrees } = yield* fixture(state);
      const add = (name: string) =>
        `git -C "$T3_PROJECT_ROOT/${name}" worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH/${name}"`;
      const commit = `git -C "$T3_WORKTREE_PROJECT_PATH/api" commit -q --allow-empty -m mine`;
      yield* fs.writeFileString(
        path.join(state.workspaceRoot, "t3.json"),
        JSON.stringify({
          worktreeLayout: {
            create: `mkdir -p "$T3_WORKTREE_PROJECT_PATH" && ${add("api")} && ${add("web")} && ${commit} && exit 1`,
          },
        }),
      );
      yield* approveLayoutCommands;

      yield* Effect.flip(attempt());

      assert.deepEqual([yield* worktrees(api), yield* worktrees(web)], [[], []]);
      assert.equal(yield* branches(api), "feature mine\nmain initial");
      assert.equal(yield* branches(web), "main initial");
    }),
  ),
);
