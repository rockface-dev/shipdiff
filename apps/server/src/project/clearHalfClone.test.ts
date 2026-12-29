import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectCloneSnapshot } from "@t3tools/contracts/projectClone";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ProjectCloneTracker from "./ProjectCloneTracker.ts";

const layerTest = ProjectCloneTracker.layer.pipe(
  Layer.provide(SourceControlRepositoryService.layer),
  Layer.provide(
    Layer.effect(
      SourceControlProviderRegistry.SourceControlProviderRegistry,
      SourceControlProviderRegistry.makeWithProviders([]),
    ),
  ),
  Layer.provide(VcsDriverRegistry.layer),
  Layer.provide(TestSourceControlHost.layer()),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "clear-half-clone-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const projectId = ProjectId.make("project-1");
const hooks: ProjectCloneTracker.ProjectCloneHooks = {
  createProject: () => Effect.void,
  onCloned: () => Effect.void,
};

/** Starts a clone that git gives up on after writing `.git`: "Clone succeeded, but checkout failed." */
const failedClone = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "clear-half-clone-" });
  const origin = path.join(root, "origin");
  const folder = path.join(root, "folder");
  const git = (cwd: string, args: ReadonlyArray<string>, stdin?: string) =>
    driver
      .execute({
        operation: "clear-half-clone-test",
        cwd,
        args: ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
        ...(stdin === undefined ? {} : { stdin }),
      })
      .pipe(Effect.map((result) => result.stdout.trim()));
  yield* fs.makeDirectory(origin);
  yield* git(origin, ["init", "-b", "main"]);
  yield* fs.writeFileString(path.join(origin, "file.txt"), "theirs\n");
  yield* git(origin, ["add", "."]);
  yield* git(origin, ["commit", "-m", "good"]);
  const good = yield* git(origin, ["rev-parse", "HEAD"]);
  // No checkout writes a path inside `.git`.
  const blob = yield* git(origin, ["rev-parse", "HEAD:file.txt"]);
  const inner = yield* git(origin, ["mktree"], `100644 blob ${blob}\tx\n`);
  const tree = yield* git(origin, ["mktree"], `040000 tree ${inner}\t.git\n`);
  const bad = yield* git(origin, ["commit-tree", tree, "-m", "bad"]);
  yield* git(origin, ["update-ref", "refs/heads/main", bad]);

  const awaitPhase = (phase: ProjectCloneSnapshot["phase"]) =>
    tracker.stream.pipe(
      Stream.map((clones) => clones.find((clone) => clone.projectId === projectId)),
      Stream.filter((clone): clone is ProjectCloneSnapshot => clone?.phase === phase),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  yield* tracker.start(
    {
      projectId,
      title: "folder",
      createdAt: "2026-01-01T00:00:00.000Z",
      remoteUrl: origin,
      destinationPath: folder,
    },
    hooks,
  );
  assert.include((yield* awaitPhase("failed")).error, "checkout failed");
  yield* git(origin, ["update-ref", "refs/heads/main", good]);
  return { awaitPhase, folder, fs, git, origin, path, root, tracker };
});

it.effect("retrying and removing a failed clone keep what a person cloned there by hand", () =>
  Effect.gen(function* () {
    const { awaitPhase, folder, fs, git, origin, path, root, tracker } = yield* failedClone;
    yield* git(root, ["clone", origin, "folder"]);
    yield* fs.writeFileString(path.join(folder, "note.txt"), "mine\n");
    yield* git(folder, ["add", "note.txt"]);
    yield* git(folder, ["commit", "-m", "mine"]);
    const mine = yield* git(folder, ["rev-parse", "HEAD"]);
    const assertKept = Effect.gen(function* () {
      assert.equal(yield* fs.readFileString(path.join(folder, "note.txt")), "mine\n");
      assert.equal(yield* git(folder, ["rev-parse", "HEAD"]), mine);
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      assert.isTrue(yield* tracker.retry(projectId));
      assert.equal(
        (yield* awaitPhase("failed")).error,
        "Destination path already exists and is not empty.",
      );
      yield* assertKept;
    }
    yield* tracker.discard(projectId);
    assert.isNull(yield* tracker.get(projectId));
    yield* assertKept;
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a failed clone has left nothing behind, so a retry can succeed", () =>
  Effect.gen(function* () {
    const { awaitPhase, folder, fs, path, tracker } = yield* failedClone;
    assert.deepEqual(yield* fs.readDirectory(folder), []);
    assert.isTrue(yield* tracker.retry(projectId));
    yield* awaitPhase("done");
    assert.equal(yield* fs.readFileString(path.join(folder, "file.txt")), "theirs\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
