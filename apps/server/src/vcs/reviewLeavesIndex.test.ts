import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "review-leaves-index-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect.each(["working-tree", "branch-range"] as const)(
  "a %s review takes no index lock for touched files, and does not list them",
  (sourceKind) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "review-leaves-index-" });
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (...args: ReadonlyArray<string>) =>
        driver.execute({ operation: "review-leaves-index-test", cwd, args });
      yield* git("init", "-b", "main");
      yield* git("config", "user.email", "test@example.test");
      yield* git("config", "user.name", "Test");
      yield* fs.writeFileString(path.join(cwd, "changed.txt"), "before\n");
      yield* fs.writeFileString(path.join(cwd, "touched.txt"), "same\n");
      yield* fs.writeFileString(path.join(cwd, ".gitattributes"), "*.dat -diff\n");
      for (const file of [
        "changed.bin",
        "committed.bin",
        "touched file.bin",
        "touched file.bin\r",
      ]) {
        yield* fs.writeFileString(path.join(cwd, file), "same\0");
      }
      for (const file of ["changed.dat", "touched.dat"]) {
        yield* fs.writeFileString(path.join(cwd, file), "same\n");
      }
      yield* git("add", ".");
      yield* git("commit", "-m", "initial");
      yield* git("checkout", "-b", "feature");
      yield* fs.writeFileString(path.join(cwd, "committed.bin"), "new!\0");
      yield* git("commit", "-am", "binary");
      yield* fs.writeFileString(path.join(cwd, "changed.txt"), "after\n");
      yield* fs.writeFileString(path.join(cwd, "changed.bin"), "new!\0");
      yield* fs.writeFileString(path.join(cwd, "changed.dat"), "new!\n");
      // Read as a line, this name is the touched file's.
      yield* fs.writeFileString(path.join(cwd, "touched file.bin\r"), "new!\0");
      for (const file of ["touched.txt", "touched file.bin", "touched.dat", "committed.bin"]) {
        yield* fs.utimes(path.join(cwd, file), 1_000_000_000, 1_000_000_000);
      }
      const index = path.join(cwd, ".git", "index");
      const before = yield* fs.readFile(index);

      const preview = yield* driver.getReviewDiffPreview({
        cwd,
        baseRef: "main",
        sourceKind,
        includeFileFingerprints: true,
      });

      const source = preview.sources.find(({ kind }) => kind === sourceKind);
      assert.deepEqual(
        source?.files?.map((file) => file.path),
        [
          "changed.bin",
          "changed.dat",
          "changed.txt",
          // Only touched since its commit, but the base branch has other content.
          ...(sourceKind === "branch-range" ? ["committed.bin"] : []),
          "touched file.bin\r",
        ],
      );
      assert.include(source?.diff, "+after");
      assert.notInclude(source?.diff, "touched.");
      // Git writes the index only under index.lock, which a stopped Git can leave behind.
      assert.deepEqual(yield* fs.readFile(index), before);
    }).pipe(Effect.provide(layerTest)),
);
