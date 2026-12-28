import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import { makeRequireUntouchedWorktree } from "./cancelledWorktree.ts";

const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

it.live("a file beside the links and repositories of a plain task folder keeps it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cancelled-" }));
    const project = path.join(tmp, "project");
    const api = path.join(project, "libs", "api");
    yield* fs.makeDirectory(api, { recursive: true });
    yield* fs.writeFileString(path.join(project, "readme.txt"), "linked, not copied\n");
    const state: TaskFoldersTestState = {
      workspaceRoot: project,
      trackedFolders: [{ path: api, name: "api" }],
      thread: null,
    };
    const layerGit = GitVcsDriver.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(tmp, { prefix: "cancelled-" })),
      Layer.provideMerge(layerPlatform),
    );
    yield* Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["config", "user.email", "test@example.test"],
        ["config", "user.name", "Test"],
        ["commit", "--allow-empty", "-m", "initial"],
      ]) {
        yield* git.execute({ operation: "cancelled-test", cwd: api, args });
      }
      const folders = yield* TaskFolders.TaskFolders;
      const plan = yield* folders.plan({ projectId: taskFoldersTestProjectId });
      assert(plan !== null);
      const branch = "feature/work";
      const { taskFolder } = yield* folders.create({
        plan,
        branch,
        projectStart: { refName: "HEAD", baseRefName: "HEAD" },
        startFromOrigin: false,
        projectCommands: "permitted",
      });
      const requireUntouched = yield* makeRequireUntouchedWorktree;
      yield* requireUntouched(taskFolder.projectPath, branch);

      const notes = path.join(taskFolder.projectPath, "libs", "notes.txt");
      yield* fs.writeFileString(notes, "MINE\n");
      const error = yield* requireUntouched(taskFolder.projectPath, branch).pipe(Effect.flip);
      assert.equal(error.message.includes(notes), true, error.message);
    }).pipe(Effect.provide(layerTaskFoldersWithGit(state).pipe(Layer.provideMerge(layerGit))));
  }).pipe(Effect.scoped, Effect.provide(layerPlatform)),
);
