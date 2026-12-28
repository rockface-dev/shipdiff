import { RelayEnvironmentUnlinkParams } from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";

const LINKING: ReadonlySet<string> = new Set(["createEnvironmentLinkChallenge", "linkEnvironment"]);
const OWN_COMPUTER: ReadonlySet<string> = new Set([
  "unlinkEnvironment",
  "releaseEnvironmentTunnel",
]);

// The same schema as the routes: it trims, and an untrimmed ID would name no link here.
const decodeParams = Schema.decodeUnknownEffect(RelayEnvironmentUnlinkParams);

/**
 * True for an unlink let through without a proof, because this computer had no link then. The
 * handler reads the link again, and must not remove one that appeared in between.
 */
export const WithoutProof = Context.Reference<boolean>("t3code-relay/auth/CliTokenWithoutProof", {
  defaultValue: () => false,
});

/**
 * What the command line's account token may call: linking, and taking away the computer that asks.
 * That computer proves itself with its relay credential. Every other account route needs a browser
 * or app session, also a route added later.
 */
export const make = Effect.gen(function* () {
  const links = yield* EnvironmentLinks.EnvironmentLinks;
  const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
  return Effect.fn("relay.auth.cli_token_reach")(
    function* (userId: string, endpoint: string) {
      if (LINKING.has(endpoint)) return "allowed";
      if (!OWN_COMPUTER.has(endpoint)) return "refused";
      const { environmentId } = yield* decodeParams(yield* HttpRouter.params);
      const link = yield* links.getForUser({ userId, environmentId });
      // Without a link, unlinking only finishes a removal whose tunnel could not be deleted.
      if (link === null) return endpoint === "unlinkEnvironment" ? "without-proof" : "refused";
      const request = yield* HttpServerRequest.HttpServerRequest;
      const own = yield* credentials.authenticate(request.headers["x-environment-token"] ?? "");
      // Compare keys, not IDs: another account can link the same public ID with its own key.
      return Option.isSome(own) && own.value.environmentPublicKey === link.environmentPublicKey
        ? "allowed"
        : "refused";
    },
    Effect.orElseSucceed(() => "refused" as const),
  );
});
