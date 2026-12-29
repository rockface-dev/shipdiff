import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as SshAuth from "./auth.ts";
import * as SshTunnel from "./tunnel.ts";

const EXITED = ChildProcessSpawner.ExitCode(0);
const hosts = ["one", "two"] as const;
const target = (alias: string) => ({ alias, hostname: alias, username: null, port: null });

it.effect("closing every tunnel leaves the remote servers running; ending the app stops them", () =>
  Effect.gen(function* () {
    // What each ssh process did, in order: the host and "launch", "open", "close" or "stop".
    const steps: string[] = [];
    const taken = () => steps.splice(0).toSorted();
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        const args = command._tag === "StandardCommand" ? command.args.map(String) : [];
        const host = hosts.find((name) => args.includes(name));
        const exited = yield* Deferred.make<typeof EXITED>();
        const tunnel = args.includes("-N");
        if (!args.includes("-G")) {
          steps.push(`${host} ${tunnel ? "open" : args.includes("-c") ? "launch" : "stop"}`);
        }
        if (!tunnel) yield* Deferred.succeed(exited, EXITED);
        const stdout = Stream.make(
          new TextEncoder().encode(
            args.includes("-c") ? '{"remotePort":3773,"serverKind":"managed"}\n' : "",
          ),
        );
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(123),
          stdout,
          stderr: Stream.empty,
          all: stdout,
          exitCode: Deferred.await(exited),
          exitStatus: Effect.map(Deferred.await(exited), (code) => ({ _tag: "Exited", code })),
          isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
          kill: () =>
            Deferred.succeed(exited, EXITED).pipe(
              Effect.map((first) => {
                if (first) steps.push(`${host} close`);
              }),
            ),
          stdin: Sink.drain,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        });
      }),
    );
    const layer = Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 200 }))),
        ),
      ),
      Layer.succeed(
        NetService.NetService,
        NetService.NetService.of({
          canListenOnHost: () => Effect.succeed(true),
          probeListenOnHost: () => Effect.succeed(true),
          isPortAvailableOnLoopback: () => Effect.succeed(true),
          hasListenerOnHost: () => Effect.succeed(true),
          reserveLoopbackPort: () => Effect.succeed(41_773),
          findAvailablePort: (preferred) => Effect.succeed(preferred),
        }),
      ),
      SshAuth.SshPasswordPrompt.disabledLayer,
      SshTunnel.SshEnvironmentManager.layer({
        resolveCliRunner: Effect.succeed({ archiveVersion: "1.2.3" }),
      }),
    );

    yield* Effect.gen(function* () {
      const manager = yield* SshTunnel.SshEnvironmentManager;
      const connect = Effect.forEach(hosts, (host) => manager.ensureEnvironment(target(host)));
      yield* connect;
      assert.deepEqual(taken(), ["one launch", "one open", "two launch", "two open"]);

      yield* manager.closeAllTunnels;
      assert.deepEqual(taken(), ["one close", "two close"]);

      // An install that fails keeps this app, and its windows connect again.
      yield* connect;
      assert.deepEqual(taken(), ["one launch", "one open", "two launch", "two open"]);

      // A quit stops them before the scope ends, and only once.
      yield* manager.stopAllServers;
      assert.deepEqual(taken(), ["one close", "one stop", "two close", "two stop"]);
      yield* manager.stopAllServers;
      assert.deepEqual(taken(), []);

      yield* connect;
      assert.deepEqual(taken(), ["one launch", "one open", "two launch", "two open"]);
    }).pipe(Effect.provide(layer), Effect.scoped);

    assert.deepEqual(taken(), ["one close", "one stop", "two close", "two stop"]);
  }),
);
