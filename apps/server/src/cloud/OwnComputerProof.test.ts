import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Tracer from "effect/Tracer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestConsole from "effect/testing/TestConsole";

import { runCliWith } from "../binCli.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { RELAY_ENVIRONMENT_CREDENTIAL_SECRET } from "./config.ts";
import * as OwnComputerProof from "./OwnComputerProof.ts";

const RELAY = "https://relay.example.test";

it.effect("the credential is sent, but is in no span that lists headers, and in no error", () =>
  Effect.gen(function* () {
    const spans: Array<Tracer.Span> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const sent: Array<string | undefined> = [];
    const httpClient = HttpClient.make((request) => {
      sent.push(request.headers["x-environment-token"]);
      const cause = new Error("offline");
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
      );
    });
    const credential = Option.some(new TextEncoder().encode("the-credential"));
    const cause = yield* HttpClientRequest.delete(`${RELAY}/v1/client/environment-links/env`).pipe(
      OwnComputerProof.execute(httpClient, credential),
      Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
      Effect.withTracer(tracer),
      Effect.sandbox,
      Effect.flip,
    );
    assert.deepEqual(sent, ["the-credential"]);
    const attributes = spans.flatMap((span) => [...span.attributes]);
    assert.notInclude(attributes.flat().join("\n"), "the-credential");
    // The header is in the span, so the credential's absence says something.
    assert.deepInclude(attributes, ["http.request.header.x-environment-token", "<redacted>"]);
    assert.notInclude(Cause.pretty(cause), "the-credential");
  }),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "t3 connect unlink proves which computer asks",
  (it) => {
    it.effect("also after the running server deleted the credential, until the relay agrees", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-own-computer-proof-" });
        const secrets = `${baseDir}/userdata/secrets`;
        const credential = `${secrets}/${RELAY_ENVIRONMENT_CREDENTIAL_SECRET}.bin`;
        const copy = `${secrets}/cloud-relay-unsettled-credential.bin`;
        yield* fs.makeDirectory(secrets, { recursive: true });
        yield* fs.writeFileString(credential, "the-credential");
        yield* fs.writeFileString(
          `${secrets}/cloud-cli-oauth-token.bin`,
          '{"accessToken":"cli-token","refreshToken":"r","expiresAtEpochMs":9000000000000000}',
        );
        yield* persistServerRuntimeState({
          path: `${baseDir}/userdata/server-runtime.json`,
          state: {
            ...(yield* makePersistedServerRuntimeState({
              config: { host: "127.0.0.1", devUrl: undefined },
              port: 3773,
            })),
            pid: process.pid,
          },
        });

        const relayAnswers = [503, 200, 200];
        const seen: Array<Record<string, unknown>> = [];
        const layerHttp = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(
            Effect.fnUntraced(function* (request) {
              const reply = (body: unknown, status = 200) =>
                HttpClientResponse.fromWeb(request, Response.json(body, { status }));
              const files = {
                original: yield* Effect.orDie(fs.exists(credential)),
                copy: yield* Effect.orDie(fs.exists(copy)),
              };
              if (!request.url.startsWith(RELAY)) {
                seen.push({ asked: "running server", ...files });
                yield* Effect.orDie(fs.remove(credential, { force: true }));
                return reply({ ok: true, endpointRuntimeStatus: null });
              }
              assert.equal(request.headers["authorization"], "Bearer cli-token");
              const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
              assert.equal(Option.getOrUndefined(init)?.redirect, "error");
              const proof = request.headers["x-environment-token"];
              seen.push({ asked: "relay", proof, ...files });
              const status = relayAnswers.shift()!;
              return reply({ ok: status === 200 }, status);
            }),
          ),
        );
        const warnings: Array<string> = [];
        const unlink = runCliWith(["connect", "unlink", "--base-dir", baseDir], {
          version: "0.0.0",
          cloudEnabled: true,
        }).pipe(
          Effect.updateService(Console.Console, (console) => ({
            ...console,
            warn: (...args: ReadonlyArray<unknown>) => {
              warnings.push(args.join(" "));
            },
          })),
          Effect.provide(
            Layer.mergeAll(
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_RELAY_URL: RELAY } })),
              Layer.fresh(TestConsole.layer),
              layerHttp,
            ),
          ),
        );

        yield* unlink;
        // The copy is there before the running server deletes the original: a crash loses nothing.
        assert.deepEqual(seen.splice(0), [
          { asked: "running server", original: true, copy: true },
          { asked: "relay", proof: "the-credential", original: false, copy: true },
        ]);
        assert.include(warnings.join("\n"), "again when the relay is reachable");
        yield* unlink;
        assert.deepEqual(seen.splice(0), [
          { asked: "running server", original: false, copy: true },
          { asked: "relay", proof: "the-credential", original: false, copy: true },
        ]);
        // The relay removed this computer, so nothing is left to prove.
        yield* unlink;
        assert.deepEqual(seen, [
          { asked: "running server", original: false, copy: false },
          { asked: "relay", proof: undefined, original: false, copy: false },
        ]);
      }),
    );
  },
);
