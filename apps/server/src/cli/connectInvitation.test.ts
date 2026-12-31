import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestConsole from "effect/testing/TestConsole";

import { runCliWith } from "../binCli.ts";

/** A sign-in service that gives a link and a code, and says yes at the first question. */
const layerSignInService = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json(
          request.url.endsWith("/oauth/device_authorization")
            ? {
                device_code: "device-code-1",
                user_code: "BCDF-GHJK",
                verification_uri: "https://accounts.example.test/device",
                expires_in: 600,
                interval: 0,
              }
            : {
                access_token: "access-token-1",
                refresh_token: "refresh-token-1",
                expires_in: 3600,
                token_type: "bearer",
              },
        ),
      ),
    ),
  ),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "t3 connect login without a browser",
  (it) => {
    it.effect("says beside the link that accounts are by invitation, and what works without", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-connect-invitation-" });
        yield* runCliWith(["connect", "login", "--headless", "--base-dir", baseDir], {
          version: "0.0.0",
          cloudEnabled: true,
        });
        const printed = (yield* TestConsole.logLines).join("\n");
        assert.include(printed, "https://accounts.example.test/device");
        assert.include(
          printed,
          "Accounts are by invitation for now. Without one, use `t3 up --lan`",
        );
        assert.include(printed, "Signed in");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: {
                  T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==",
                  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_client_test",
                  T3CODE_HOSTED_APP_URL: "https://hosted.example.test",
                },
              }),
            ),
            Layer.fresh(TestConsole.layer),
            layerSignInService,
          ),
        ),
      ),
    );
  },
);
