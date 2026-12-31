import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Tracer from "effect/Tracer";

/** On a kept call: how many calls of its kind have left no lines since the one kept before it. */
export const REFUSED_LEFT_OUT = "relay.refused.left_out";

const WHOLE_PER_HOUR = 20;
const THEN_ONE_IN = 100;
const HOUR_NANOS = 3_600_000_000_000n;

interface EndedSpan {
  readonly span: Tracer.Span;
  readonly exit: Exit.Exit<unknown, unknown>;
  readonly send: () => void;
}

/**
 * What the relay found out itself. What a caller only claims does not count, so a publish that is
 * shed before its sign-in is read is thinned too, on purpose: the number left out stays.
 */
const provesSignIn = ({ span, exit }: EndedSpan): boolean =>
  span.attributes.has("relay.auth.subject") ||
  span.attributes.get("relay.auth.mode") === "environment_credential" ||
  // A true session that the relay then refuses, for a wrong clock or audience.
  (span.name === "verify_clerk_bearer_token" && Exit.isSuccess(exit));

/** 499 is a caller that hung up, and from 500 on the fault is ours: neither is a refusal. */
const refusalStatus = (exit: Exit.Exit<unknown, unknown>): number | undefined =>
  Exit.isSuccess(exit) &&
  HttpServerResponse.isHttpServerResponse(exit.value) &&
  exit.value.status >= 400 &&
  exit.value.status < 499
    ? exit.value.status
    : undefined;

/** The log must never touch an answer, nor one span the others. */
const quietly = (act: () => void): void => {
  try {
    act();
  } catch {}
};

/**
 * Anybody can make the relay refuse a call, and each would leave up to 9 KB in the trace log. So of
 * each kind (status and route) the first in an hour are kept whole, then one in a hundred. A call's
 * spans wait until its server span ends, because only then its answer is known.
 */
export const makeRefusedCallThinning = () => {
  const kinds = new Map<string, { hour: bigint; seen: number; leftOut: number }>();

  const isLeftOut = (
    call: ReadonlyArray<EndedSpan>,
    { span, exit }: EndedSpan,
    endTime: bigint,
  ): boolean => {
    const status = refusalStatus(exit);
    if (status === undefined || call.some(provesSignIn)) return false;
    const kind = `${status} ${String(span.attributes.get("http.route"))}`;
    const hour = endTime / HOUR_NANOS;
    const count = kinds.get(kind) ?? { hour, seen: 0, leftOut: 0 };
    kinds.set(kind, count);
    if (count.hour !== hour) {
      count.hour = hour;
      count.seen = 0;
    }
    count.seen += 1;
    if (count.seen > WHOLE_PER_HOUR && (count.seen - WHOLE_PER_HOUR) % THEN_ONE_IN !== 0) {
      count.leftOut += 1;
      return true;
    }
    if (count.leftOut > 0) span.attribute(REFUSED_LEFT_OUT, count.leftOut);
    count.leftOut = 0;
    return false;
  };

  const holdCall = (delegate: Tracer.Tracer) => {
    const waiting: Array<EndedSpan> = [];
    let outcome: "open" | "kept" | "left out" = "open";
    const settle = (next: "kept" | "left out") => {
      outcome = next;
      for (const { send } of waiting.splice(0)) if (next === "kept") send();
    };
    const tracer = Tracer.make({
      span: (options) => {
        const span = delegate.span(options);
        const end = span.end.bind(span);
        span.end = (endTime, exit) => {
          if (outcome === "left out") return;
          const ended = { span, exit, send: () => quietly(() => end(endTime, exit)) };
          if (outcome === "kept") return ended.send();
          waiting.push(ended);
          if (span.kind !== "server") return;
          let leftOut = false;
          quietly(() => {
            leftOut = isLeftOut(waiting, ended, endTime);
          });
          settle(leftOut ? "left out" : "kept");
        };
        return span;
      },
      ...(delegate.context ? { context: delegate.context } : {}),
    });
    /** Whatever happened to the call, its spans never stay behind undecided. */
    const keepUndecided = Effect.sync(() => {
      if (outcome === "open") settle("kept");
    });
    return { tracer, keepUndecided, keepFromNowOn: () => settle("kept") };
  };

  const serve = <A, E, R>(handle: Effect.Effect<A, E, R>, call: ReturnType<typeof holdCall>) =>
    handle.pipe(Effect.withTracer(call.tracer), Effect.ensuring(call.keepUndecided));

  return <A, E, R, BuildError, BuildRequirements>(
    build: Effect.Effect<Effect.Effect<A, E, R>, BuildError, BuildRequirements>,
  ) =>
    Effect.flatMap(Effect.tracer, (buildTracer) => {
      if (buildTracer === Tracer.nativeTracer) {
        // Built once, without a trace: each request brings its own tracer.
        return Effect.map(build, (handle) =>
          Effect.flatMap(Effect.tracer, (tracer) =>
            tracer === Tracer.nativeTracer ? handle : serve(handle, holdCall(tracer)),
          ),
        );
      }
      // The Worker builds the app anew for each request, and route handlers keep the tracer of the
      // build. So the build and its one request are held together.
      const call = holdCall(buildTracer);
      let served = false;
      return build.pipe(
        Effect.withTracer(call.tracer),
        Effect.onError(() => call.keepUndecided),
        Effect.map((handle) =>
          Effect.suspend(() => {
            if (served) {
              // Never expected. Too many lines are better than a relay that says nothing.
              call.keepFromNowOn();
              return handle;
            }
            served = true;
            return serve(handle, call);
          }),
        ),
      );
    });
};
