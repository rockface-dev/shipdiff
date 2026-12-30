import { describe, it } from "@effect/vitest";

import * as Story from "../testkit/story/Story.ts";

const { Auth, Connection } = Story;

describe("Spec: a saved address that now belongs to another computer", () => {
  it.effect("keeps retrying when the address was found automatically, and reconnects", () => {
    const lan = "http://172.16.20.71:3773";
    const saved = "http://studio.example.test:3773";
    const box = Story.Host.define("env-reassigned", {
      label: "Studio",
      httpBaseUrl: saved,
      aliasOrigins: [lan],
    });
    const off = { httpSilent: true, socketSilent: true };

    return Story.make({ name: "learned-address-reassigned", hosts: [box] })(
      Story.Client.registerBearer(box, { httpBaseUrl: saved, connectionId: "bearer:studio" }),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Connection.pushDiscovery(box, { directEndpoints: [{ httpBaseUrl: lan, kind: "lan" }] }),
      Connection.stepUntil(box, { step: "100 millis", maxSteps: 20, preparedUrlIncludes: lan }),
      Connection.expectState(box, { phase: "connected", prepared: { httpBaseUrlContains: lan } }),
      // A session that lasted keeps its address first in line.
      Story.advance("31 seconds"),

      // The computer goes off, and the router gives its address to another one.
      Auth.setIdentity(box, "env-other-computer", { origin: lan }),
      Connection.setEndpoint(box, { origin: saved, ...off }),
      Auth.rememberCounts(box, { origin: lan }),
      Story.Host.dropSockets(box),
      Story.Client.awaitPhase(box, "backoff"),
      ...Array.from({ length: 12 }, () => Story.advance("5 seconds")),
      Auth.expectCounts(box, { wsTicketFetchesDelta: 0, origin: lan }),

      // "blocked" is never retried, so only a computer that was still being tried comes back.
      Connection.setEndpoint(box, { origin: saved, httpSilent: false, socketSilent: false }),
      Connection.stepUntil(box, {
        step: "5 seconds",
        maxSteps: 20,
        preparedUrlIncludes: saved,
        connected: true,
      }),
      Connection.expectState(box, { phase: "connected", prepared: { httpBaseUrlContains: saved } }),
    );
  });

  it.effect("still stops, and says why, when a person typed the address", () => {
    const typed = "http://172.16.20.72:3773";
    const box = Story.Host.define("env-typed", { label: "Typed", httpBaseUrl: typed });

    return Story.make({ name: "typed-address-reassigned", hosts: [box] })(
      Auth.setIdentity(box, "env-other-computer", { origin: typed }),
      Story.Client.registerBearer(box, { httpBaseUrl: typed, connectionId: "bearer:typed" }),
      Story.Client.awaitPhase(box, "blocked"),
      Connection.expectState(box, {
        phase: "blocked",
        failure: { tag: "ConnectionBlockedError", reason: "configuration" },
      }),
    );
  });
});
