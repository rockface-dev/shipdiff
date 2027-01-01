import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import { serviceCommand } from "./service.ts";
import { besideRunningServer } from "./waitForServer.testkit.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NetService.layer, FetchHttpClient.layer))(
  "t3 service install",
  (it) => {
    it.effect.each([
      { label: "the first time", installed: false, says: 1 },
      { label: "not at a repair", installed: true, says: 0 },
    ])("says how to open the app on this machine: $label", ({ installed, says }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-open-" });
        const paths = { unitPath: `${baseDir}/t3code.service`, logPath: `${baseDir}/service.log` };
        const service = BootService.BootService.of({
          status: Effect.succeed({ supported: true, installed, current: false, ...paths }),
          withStopped: (operation) => operation,
          restart: Effect.succeed("restarted"),
          install: () => Effect.succeed({ program: ["t3"], baseDir, ...paths }),
          uninstall: Effect.succeed(false),
        });
        const install = Command.runWith(serviceCommand, { version: packageJson.version });
        const lines = yield* install(["install", "--base-dir", baseDir]).pipe(
          Effect.andThen(TestConsole.logLines),
          besideRunningServer(baseDir),
          Effect.provideService(BootService.BootService, service),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provide(
            Layer.mergeAll(
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
              Layer.fresh(TestConsole.layer),
            ),
          ),
        );
        const open = lines.map(String).filter((line) => line.startsWith("To open it"));
        expect(open).toHaveLength(says);
        for (const line of open) expect(line).toContain(`pair --base-dir ${baseDir}\``);
      }),
    );
  },
);
