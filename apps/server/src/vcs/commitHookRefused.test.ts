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
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "commit-hook-refused-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect.each(["pre-commit", "commit-msg"])(
  "a commit that the %s hook refuses names the hook and keeps its words out",
  (name) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "commit-hook-refused-" });
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (...args: ReadonlyArray<string>) =>
        driver.execute({ operation: "commit-hook-refused-test", cwd, args });
      yield* git("init");
      yield* git("config", "user.email", "test@example.test");
      yield* git("config", "user.name", "Test");
      yield* git("config", "core.hooksPath", ".git/hooks");
      yield* git("commit", "--allow-empty", "-m", "initial");
      const head = (yield* git("rev-parse", "HEAD")).stdout;
      yield* fs.writeFileString(path.join(cwd, "app.py"), "import\n");
      yield* fs.makeDirectory(path.join(cwd, ".git", "hooks"), { recursive: true });
      // Words that Git itself could have said must not be read as Git's.
      yield* fs.writeFileString(
        path.join(cwd, ".git", "hooks", name),
        "#!/bin/sh\necho 'fatal: Authentication failed, app.py line 3' >&2\nexit 3\n",
      );
      yield* fs.chmod(path.join(cwd, ".git", "hooks", name), 0o755);

      const error = yield* driver.commit(cwd, "Add app", "", { stage: {} }).pipe(Effect.flip);

      assert.include(
        error.message,
        `The ${name} hook exited with status 3, so nothing was committed.`,
      );
      assert.notInclude(error.message, "app.py");
      assert.notInclude(error.message, "authentication_failed");
      assert.equal((yield* git("rev-parse", "HEAD")).stdout, head);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
