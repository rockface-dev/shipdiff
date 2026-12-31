import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { ApnsHttpRequestError } from "./ApnsClient.ts";
import { apnsFailure, laterTry } from "./apnsOutcomes.ts";

const requestError = (cause: unknown, status: number | null = null) =>
  new ApnsHttpRequestError({
    requestKind: "push-notification",
    event: null,
    environment: "production",
    bundleId: "com.t3tools.t3code",
    tokenSuffix: "00000000",
    stage: status === null ? "send" : "read-response",
    status,
    cause,
  });

const NOW = DateTime.makeUnsafe("2027-01-15T08:00:00.000Z");
const unanswered = (cause: unknown, status?: number) => ({
  ok: false,
  status: 0,
  apnsId: null,
  failure: apnsFailure(requestError(cause, status)),
});
const notification = {
  title: "Thread",
  body: "Input: Project",
  environmentId: "env",
  threadId: "thread",
  deepLink: "/threads/env/thread",
};

describe("a request to Apple without an answer", () => {
  const queuedAt = DateTime.formatIso(NOW);

  it("a broken connection: a notification goes again, a card's alert cannot be merged", () => {
    const broken = unanswered(new Error("TransportError"));
    expect(laterTry(broken, { queuedAt, notification }, NOW)).toEqual({ retryInSeconds: 30 });
    expect(laterTry(broken, { queuedAt }, NOW)).toBeUndefined();
  });

  it("an answer whose text was cut off counts by its status", () => {
    const cut = new Error("DecodeError");
    expect(laterTry(unanswered(cut, 503), { queuedAt }, NOW)).toEqual({ retryInSeconds: 30 });
    expect(laterTry(unanswered(cut, 200), { queuedAt, notification }, NOW)).toBeUndefined();
  });

  it("Apple's pause can be a date", () => {
    const busy = (retryAfter: string) =>
      laterTry({ ok: false, status: 429, apnsId: null, retryAfter }, { queuedAt }, NOW);
    expect(busy("Fri, 15 Jan 2027 08:01:30 GMT")).toEqual({ retryInSeconds: 90 });
    expect(busy("soon")).toEqual({ retryInSeconds: 30 });
  });
});
