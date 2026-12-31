import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import * as ProcessRunner from "../processRunner.ts";
import { uninstallCommand } from "./uninstall.ts";
import { describeKeptFiles } from "./uninstallKeeps.ts";

const layerTest = Layer.mergeAll(NodeServices.layer, NetService.layer, FetchHttpClient.layer);

it.layer(layerTest)("what t3 uninstall keeps", (it) => {
  it.effect("names the folders with a person's projects and workflows, and leaves them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-keeps-" });
      const page = path.join(baseDir, "projects", "my-first-page", "index.html");
      yield* fs.makeDirectory(path.dirname(page), { recursive: true });
      yield* fs.writeFileString(page, "mine");
      const workflow = path.join(baseDir, "workflows", "release.ts");
      yield* fs.makeDirectory(path.dirname(workflow));
      yield* fs.writeFileString(workflow, "mine too");
      yield* fs.makeDirectory(path.join(baseDir, "worktrees"));
      yield* fs.makeDirectory(path.join(baseDir, "runtime", "versions"), { recursive: true });

      const layerBootService = BootService.layer({
        baseDir,
        logsDir: path.join(baseDir, "userdata", "logs"),
        cliVersion: packageJson.version,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            ProcessRunner.layer,
            // No service manager here, so none of this computer's is asked.
            Layer.succeed(HostProcess.Platform, "freebsd"),
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: baseDir } })),
          ),
        ),
      );
      const lines = yield* Command.runWith(uninstallCommand, { version: packageJson.version })([
        "--base-dir",
        baseDir,
        "--yes",
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((logged) => logged.join("\n").split("\n")),
        Effect.provide(layerBootService),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provideService(HostProcess.HomeDirectory, baseDir),
        Effect.provideService(HostProcess.IsExecutable, false),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      const said = lines.findIndex((line) => line.includes(path.join(baseDir, "projects")));
      const removed = lines.findIndex((line) => line.startsWith("Removed "));
      assert.isAtLeast(said, 0);
      assert.isAbove(removed, said);
      assert.include(lines[said], path.dirname(workflow));
      // Empty, so there is nothing to copy from it.
      assert.notInclude(lines[said], path.join(baseDir, "worktrees"));
      assert.isFalse(yield* fs.exists(path.join(baseDir, "runtime")));
      assert.equal(yield* fs.readFileString(page), "mine");
      assert.equal(yield* fs.readFileString(workflow), "mine too");
    }),
  );

  it.effect("speaks only of threads and settings when there are no such files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-keeps-" });
      const userdataDir = path.join(baseDir, "userdata");
      assert.equal(
        yield* describeKeptFiles({ baseDir, userdataDir }),
        `Your threads and settings under ${userdataDir} are kept. Delete that directory yourself if you want them gone too.`,
      );
    }),
  );
});
