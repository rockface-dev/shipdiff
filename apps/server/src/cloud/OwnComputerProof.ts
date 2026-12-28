import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Headers from "effect/http/Headers";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { RELAY_ENVIRONMENT_CREDENTIAL_SECRET } from "./config.ts";

const HEADER = "x-environment-token";
/** The credential of a link that is gone here but that the relay may still list. */
const UNSETTLED_CREDENTIAL_SECRET = "cloud-relay-unsettled-credential";

/**
 * Sends a request made with the account token, with the relay credential beside it: the relay lets
 * that token take away only the computer the credential belongs to.
 */
export const execute =
  (httpClient: HttpClient.HttpClient, credential: Option.Option<Uint8Array>) =>
  (request: HttpClientRequest.HttpClientRequest) =>
    httpClient
      .execute(
        Option.match(credential, {
          onNone: () => request,
          onSome: (bytes) =>
            HttpClientRequest.setHeader(request, HEADER, new TextDecoder().decode(bytes)),
        }),
      )
      .pipe(
        // fetch drops Authorization when a redirect leaves the origin, but not this header.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        // Spans list no headers unless a TracerHeaderFilter says so; then this one stays hidden.
        Effect.updateService(Headers.CurrentRedactedNames, (names) => [...names, HEADER]),
      );

/**
 * The credential to unlink with: the link's own, or the one an earlier unlink could not use. The
 * copy is written first, so an unlink that is cut off after the original is gone can be retried.
 */
export const readForUnlink = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const current = yield* secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET);
  if (Option.isNone(current)) return yield* secrets.get(UNSETTLED_CREDENTIAL_SECRET);
  yield* Effect.ignore(secrets.set(UNSETTLED_CREDENTIAL_SECRET, current.value));
  return current;
  // Without a proof the relay refuses, but this computer still disconnects.
}).pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));

/** The relay no longer lists this computer, so the copy has nothing left to prove. */
export const settle = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  yield* secrets.remove(UNSETTLED_CREDENTIAL_SECRET);
}).pipe(Effect.ignore);
