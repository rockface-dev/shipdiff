import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BootService from "../cloud/bootService.ts";
import * as CliState from "../cloud/CliState.ts";
import * as ServerConfig from "../config.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { resolveCliAuthConfig } from "./config.ts";
import { statusCommand, upCommand, UpConnectHooks } from "./up.ts";

const withoutServiceManager = BootService.BootService.of({
  status: Effect.succeed({
    supported: false,
    installed: false,
    current: false,
    unitPath: "/units/t3code.service",
    logPath: "/state/logs/boot-service.log",
  }),
  withStopped: (operation) => operation,
  restart: Effect.succeed("skipped"),
  install: () => Effect.die("no service manager"),
  uninstall: Effect.succeed(false),
});

const withConnect = {
  hasCloudPublicConfig: true,
  linkEnvironmentForConnect: () => Effect.die("already linked"),
  disconnectCloud: () => Effect.die("nobody turns it off"),
};
// A fork may say here where to sign in.
const SIGN_IN = "sign in to T3 Connect with the same account.";
const CLOSED = "off for now: the running T3 Code only listens on this machine";

/** Runs the commands one after the other, in a home where this process stands in for the server. */
const printedBeside = Effect.fn("printedBeside")(function* (input: {
  readonly host: string | undefined | null;
  readonly connect?: boolean;
  readonly service?: BootService.BootService["Service"];
  readonly run: ReadonlyArray<readonly ["up" | "status", ...ReadonlyArray<string>]>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-up-closed-" });
  const env = ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }));
  if (input.host !== null) {
    yield* persistServerRuntimeState({
      path: `${baseDir}/userdata/server-runtime.json`,
      state: yield* makePersistedServerRuntimeState({
        config: { host: input.host, devUrl: undefined },
        port: 3773,
      }),
    });
  }
  if (input.connect) {
    const config = yield* resolveCliAuthConfig({ baseDir: Option.some(baseDir) }, Option.none());
    yield* CliState.setCliDesiredCloudLink(true, "managed").pipe(
      Effect.provide(ServerSecretStore.layer.pipe(Layer.provide(ServerConfig.layer(config)))),
    );
  }
  const version = { version: packageJson.version };
  return yield* Effect.forEach(input.run, ([name, ...rest]) => {
    const args = ["--base-dir", baseDir, ...rest];
    return name === "up"
      ? Command.runWith(upCommand, version)(args)
      : Command.runWith(statusCommand, version)(args);
  }).pipe(
    Effect.andThen(TestConsole.logLines),
    Effect.map((lines) => ({ baseDir, printed: lines.map(String).join("\n") })),
    Effect.provideService(BootService.BootService, input.service ?? withoutServiceManager),
    (run) => (input.connect ? run.pipe(Effect.provideService(UpConnectHooks, withConnect)) : run),
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provide(Layer.merge(env, Layer.fresh(TestConsole.layer))),
  );
});

it.layer(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, FetchHttpClient.layer),
)("beside a server in another terminal", (it) => {
  it.effect.each([
    { label: "one that listens on this machine only", host: undefined, closed: true },
    { label: "one that the local network reaches", host: "0.0.0.0", closed: false },
    { label: "none", host: null, closed: false },
  ])("t3 up --lan and t3 status say what is true: $label", ({ host, closed }) =>
    Effect.gen(function* () {
      const { baseDir, printed } = yield* printedBeside({
        host,
        run: [["up", "--lan"], ["status"]],
      });
      const count = (text: string) => printed.split(text).length - 1;
      // Once from each command.
      expect(count(CLOSED)).toBe(closed ? 2 : 0);
      expect(count("on · pairing code only")).toBe(closed ? 0 : 2);
      expect(count("Use the code on your other device.")).toBe(closed ? 0 : 1);
      expect(count("stop it (Ctrl+C in its terminal, or quit the app), then run")).toBe(
        closed ? 1 : 0,
      );
      if (closed) expect(printed).toContain(`serve --base-dir ${baseDir} --lan\`.`);
    }),
  );

  it.effect("speaks of the local network only where the account reaches the machine", () =>
    Effect.gen(function* () {
      const { printed } = yield* printedBeside({
        host: undefined,
        connect: true,
        run: [["up", "--lan"]],
      });
      expect(printed).toContain(`${SIGN_IN}\nT3 Code already runs on this machine, closed to your`);
      expect(printed).not.toContain("cannot reach");
    }),
  );

  it.effect("t3 status does not call an older service's local network on while it is closed", () =>
    Effect.gen(function* () {
      const service = BootService.BootService.of({
        ...withoutServiceManager,
        status: Effect.map(withoutServiceManager.status, (status) => ({
          ...status,
          supported: true,
          installed: true,
        })),
      });
      const closed = yield* printedBeside({ host: undefined, service, run: [["status"]] });
      expect(closed.printed).toContain(CLOSED);
      expect(closed.printed).not.toMatch(/older install/i);
      const stopped = yield* printedBeside({ host: null, service, run: [["status"]] });
      expect(stopped.printed).toContain("on · kept from an older install");
    }),
  );
});
