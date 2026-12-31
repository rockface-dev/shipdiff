import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as OtlpTracer from "effect/observability/OtlpTracer";
import * as Tracer from "effect/Tracer";

import { makeRefusedCallThinning, REFUSED_LEFT_OUT } from "./refusedCalls.ts";

const SERVER = 2; // OTLP's number for a server span.

/** As the Worker does it: one exporter's tracer around everything, and the app built for each call. */
const makeWorker = (alter: (span: Tracer.Span) => void = () => {}) => {
  const lines: Array<OtlpTracer.OtlpSpan> = [];
  const exporter = OtlpTracer.makeWith({ onEnd: (line) => lines.push(line) });
  const tracer = Tracer.make({
    span: (options) => {
      const span = exporter.span(options);
      alter(span);
      return span;
    },
  });
  const thin = makeRefusedCallThinning();

  /** The build, which gives what answers the call. */
  const build = (
    status: number,
    options: {
      readonly handler?: { readonly name: string; readonly attributes?: Record<string, unknown> };
    } = {},
  ) =>
    Effect.gen(function* () {
      yield* Effect.void.pipe(Effect.withSpan("build"));
      // Route handlers run with what was there when the app was built, its tracer too.
      const built = yield* Effect.context<never>();
      const { name = "handler", attributes = {} } = options.handler ?? {};
      return HttpMiddleware.tracer(
        Effect.succeed(HttpServerResponse.empty({ status })).pipe(
          Effect.withSpan(name, { attributes }),
          Effect.provideContext(built),
        ),
      );
    }).pipe(
      thin,
      Effect.map(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(new Request("https://relay.example.test/")),
        ),
      ),
    );
  const call = (...args: Parameters<typeof build>) =>
    build(...args).pipe(Effect.flatten, Effect.withTracer(tracer));

  return { lines, build, call, thin, tracer };
};

const named = (lines: ReadonlyArray<OtlpTracer.OtlpSpan>, name: string) =>
  lines.filter((line) => line.name === name).length;

const leftOut = (lines: ReadonlyArray<OtlpTracer.OtlpSpan>) =>
  lines
    .filter((line) => line.kind === SERVER)
    .flatMap((line) => line.attributes.filter(({ key }) => key === REFUSED_LEFT_OUT))
    .map(({ value }) => Number(value.intValue ?? value.doubleValue));

const times = <A, E, R>(count: number, effect: Effect.Effect<A, E, R>) =>
  Effect.repeat(effect, { times: count - 1 });

describe("refused calls in the trace log", () => {
  it.effect("keeps the first twenty of an hour whole, then one in a hundred with the count", () =>
    Effect.gen(function* () {
      const { lines, call } = makeWorker();
      yield* times(20, call(401));
      expect(lines).toHaveLength(60);
      yield* times(300, call(401));
      expect(lines.filter((line) => line.kind === SERVER)).toHaveLength(23);
      expect([named(lines, "build"), named(lines, "handler")]).toEqual([23, 23]);
      expect(leftOut(lines)).toEqual([99, 99, 99]);
    }),
  );

  it.effect("keeps every other call whole, however many there are", () =>
    Effect.gen(function* () {
      const { lines, call } = makeWorker();
      const kept = [
        call(200),
        call(499),
        call(500),
        call(503),
        call(403, { handler: { name: "auth", attributes: { "relay.auth.subject": "user_1" } } }),
        call(409, {
          handler: { name: "auth", attributes: { "relay.auth.mode": "environment_credential" } },
        }),
        call(401, { handler: { name: "verify_clerk_bearer_token" } }),
      ];
      yield* Effect.forEach(kept, (one) => times(30, one));
      expect(lines).toHaveLength(kept.length * 30 * 3);
      expect(leftOut(lines)).toEqual([]);
    }),
  );

  it.effect("a span that cannot be read or sent costs neither the answer nor the other lines", () =>
    Effect.gen(function* () {
      const { lines, call } = makeWorker((span) => {
        const fail = () => {
          throw new Error("broken span");
        };
        if (span.name === "build") span.end = fail; // The first of the call's lines to be sent.
        if (span.name === "handler") Object.defineProperty(span, "attributes", { get: fail });
      });
      const answers = yield* Effect.forEach(Array.from({ length: 30 }), () => call(401));
      expect(answers.map((answer) => answer.status)).toEqual(answers.map(() => 401));
      // Whose call it was cannot be told, so none is left out.
      expect(lines.filter((line) => line.kind === SERVER)).toHaveLength(30);
      expect([named(lines, "build"), named(lines, "handler")]).toEqual([0, 30]);
    }),
  );

  it.effect("keeps the spans of an app that could not be built", () =>
    Effect.gen(function* () {
      const { lines, thin, tracer } = makeWorker();
      const build: Effect.Effect<Effect.Effect<void>, string> = Effect.fail("no database").pipe(
        Effect.withSpan("build"),
      );
      yield* build.pipe(thin, Effect.flatten, Effect.withTracer(tracer), Effect.exit);
      expect(named(lines, "build")).toBe(1);
    }),
  );

  it.effect("does not go silent if one built app should serve a second call", () =>
    Effect.gen(function* () {
      const { lines, build, call, tracer } = makeWorker();
      yield* times(20, call(401));
      lines.length = 0;
      const answer = yield* build(401).pipe(Effect.withTracer(tracer));
      yield* times(3, answer).pipe(Effect.withTracer(tracer));
      // The first of the three is left out, as it should be. The others are there with their steps.
      expect(lines.filter((line) => line.kind === SERVER)).toHaveLength(2);
      expect(named(lines, "handler")).toBe(2);
    }),
  );
});
