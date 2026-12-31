import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { REFUSED_LEFT_OUT } from "../src/http/refusedCalls.ts";
import * as Story from "../testkit/story/Story.ts";

const repeat = (count: number, ...steps: ReadonlyArray<Story.StoryStep>) =>
  Array.from({ length: count }, () => steps).flat();

/** The calls that left lines: `[status, how many were left out before it]`. */
const expectKept = (label: string, expected: ReadonlyArray<readonly [number, unknown]>) =>
  Story.expect(label, ({ ctx }) => {
    // The kit lists a span when it starts. The trace log only gets those that end.
    const ended = ctx.spans.filter((span) => span.status._tag === "Ended");
    const calls = ended.filter((span) => span.kind === "server");
    expect(
      calls.map((span) => [
        span.attributes.get("http.response.status_code"),
        span.attributes.get(REFUSED_LEFT_OUT),
      ]),
    ).toEqual(expected);
    const traces = new Set(calls.map((span) => span.traceId));
    expect(ended.filter((span) => !traces.has(span.traceId)).map((span) => span.name)).toEqual([]);
  });

const kept = (count: number, status: number) =>
  Array.from({ length: count }, () => [status, undefined] as const);

describe("Spec: what refused calls leave in the trace log", () => {
  const alice = Story.User.ref("user_refused");

  it.effect("strangers cannot fill it, and one kind of refusal does not hide another", () =>
    Story.make({ name: "refused-strangers", recordSpans: true })(
      ...repeat(25, Story.User.listEnvironments(alice, { auth: "invalid" }), Story.status(401)),
      expectKept("the first twenty", kept(20, 401)),
      Story.External.clearRecorded("spans"),
      Story.do("a call to an address that does not exist", (state) =>
        Effect.asVoid(state.http("GET", "/no-such-address")),
      ),
      Story.status(404),
      expectKept("the other kind is there", kept(1, 404)),
      Story.External.clearRecorded("spans"),
      Story.advance("1 hour"),
      Story.User.listEnvironments(alice, { auth: "invalid" }),
      Story.status(401),
      expectKept("the next hour starts anew and says what is missing", [[401, 5]]),
    ),
  );

  it.effect("a person or a computer that is signed in keeps every refusal", () => {
    const box = Story.Host.ref("env-refused");
    return Story.make({ name: "refused-signed-in", recordSpans: true })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      Story.External.clearRecorded("spans"),
      // The command line's token is a true one, but may not list.
      ...repeat(25, Story.User.listEnvironments(alice, { auth: "oauth" }), Story.status(401)),
      expectKept("the person's", kept(25, 401)),
      Story.External.clearRecorded("spans"),
      Story.External.setRateLimit("allowAgentActivityPublish", () => false),
      ...repeat(25, Story.Host.publishActivity(box, "thread-1"), Story.status(429)),
      expectKept("the computer's", kept(25, 429)),
    );
  });

  it.effect(
    "a sender that switched its trace off is in it all the same, under a trace of ours",
    () => {
      const [trace, span] = ["a".repeat(32), "b".repeat(16)];
      const ask = (path: string, headers: Record<string, string>) =>
        Story.do(`GET ${path} with ${Object.keys(headers).join()}`, (state) =>
          Effect.asVoid(state.http("GET", path, { headers })),
        );
      return Story.make({ name: "refused-unsampled", recordSpans: true })(
        ask("/health", { traceparent: `00-${trace}-${span}-00` }),
        ask("/no-such-address", { b3: `${trace}-${span}-0` }),
        ask("/health", { traceparent: `00-${trace}-${span}-01` }),
        Story.expect("all three, and the last under the sender's own", ({ ctx }) => {
          const calls = ctx.spans.filter((one) => one.kind === "server");
          expect(
            calls.map((one) => [
              one.sampled,
              one.attributes.get("http.response.status_code"),
              one.traceId === trace,
            ]),
          ).toEqual([
            [true, 200, false],
            [true, 404, false],
            [true, 200, true],
          ]);
        }),
      );
    },
  );
});
