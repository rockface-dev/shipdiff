import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { RemoteEnvironmentAuthUndeclaredStatusError } from "../rpc/http.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import { mapRemoteEnvironmentError } from "./errors.ts";
import {
  type ConnectionAttemptError,
  ConnectionTransientError,
  RelayConnectionTarget,
} from "./model.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const environmentId = EnvironmentId.make("environment-1");
const target = new RelayConnectionTarget({ environmentId, label: "Host" });
const LINE_GONE = new ConnectionTransientError({
  reason: "transport",
  detail: "The line is gone.",
});
const TOO_MANY = {
  relay: new ConnectionTransientError({
    reason: "relay-unavailable",
    detail: "Too many requests.",
    httpStatus: 429,
  }),
  // As the driver hands on what the host itself, or a tunnel before it, answered.
  host: mapRemoteEnvironmentError(
    new RemoteEnvironmentAuthUndeclaredStatusError({
      status: 429,
      requestUrl: "https://host.example.test/api/auth/websocket-ticket",
    }),
  ),
};

/** One client of one host, and a line between them that the test cuts and mends. */
const makeLine = Effect.gen(function* () {
  let refusal: ConnectionAttemptError | null = null;
  let cut = yield* Deferred.make<never, ConnectionAttemptError>();
  const tries: number[] = [];
  const connect = Effect.gen(function* () {
    tries.push(yield* Clock.currentTimeMillis);
    if (refusal !== null) return yield* refusal;
    cut = yield* Deferred.make<never, ConnectionAttemptError>();
    return {
      prepared: {
        environmentId,
        label: "Host",
        httpBaseUrl: "https://host.example.test",
        socketUrl: "wss://host.example.test/ws",
        httpAuthorization: null,
        target,
      },
      session: {
        client: {} as WsRpcProtocolClient,
        initialConfig: Effect.never,
        subscribeServerConfig: () => Stream.never,
        socketOpened: Effect.void,
        ready: Effect.void,
        probe: Effect.void,
        inboundFrames: Effect.succeed(0),
        awaitingReply: Effect.succeed(false),
        closed: Deferred.await(cut),
      },
      refusedRouteIds: [],
    };
  });
  const supervisor = yield* EnvironmentSupervisor.make(
    { target, profile: Option.none(), enabled: true },
    { initiallyDesired: true },
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
        ),
        Layer.succeed(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
        ),
        Layer.succeed(
          ConnectionDriver.ConnectionDriver,
          ConnectionDriver.ConnectionDriver.of({
            connect: () => connect,
            preflight: () => Effect.succeed("silent"),
            checkHost: () => Effect.succeed("unchecked"),
          }),
        ),
      ),
    ),
  );
  return {
    refuseWith: (error: ConnectionAttemptError | null) => {
      refusal = error;
    },
    cut: Effect.suspend(() => Deferred.fail(cut, LINE_GONE)),
    connected: SubscriptionRef.get(supervisor.state).pipe(
      Effect.map((state) => state.phase === "connected"),
    ),
    /** How often the host was asked while this much time went by. */
    triesDuring: (duration: Duration.Input) =>
      Effect.suspend(() => {
        const before = tries.length;
        return TestClock.adjust(duration).pipe(Effect.map(() => tries.length - before));
      }),
  };
});

const secondsUntilConnected = (line: Effect.Success<typeof makeLine>) =>
  Effect.gen(function* () {
    for (let seconds = 0; seconds < 600; seconds += 1) {
      if (yield* line.connected) return seconds;
      yield* TestClock.adjust("1 second");
    }
    return Infinity;
  });

it.effect("is back within half a minute after each of many short cuts of a good line", () =>
  Effect.gen(function* () {
    const line = yield* makeLine;
    yield* TestClock.adjust("1 second");
    const waits: number[] = [];
    for (let cuts = 0; cuts < 9; cuts += 1) {
      yield* TestClock.adjust("20 seconds");
      yield* line.cut;
      waits.push(yield* secondsUntilConnected(line));
    }
    expect(Math.max(...waits)).toBeLessThanOrEqual(30);
  }),
);

it.effect("is back within half a minute after five minutes without a line", () =>
  Effect.gen(function* () {
    const line = yield* makeLine;
    yield* TestClock.adjust("1 minute");
    line.refuseWith(LINE_GONE);
    yield* line.cut;
    yield* TestClock.adjust("5 minutes");
    line.refuseWith(null);
    expect(yield* secondsUntilConnected(line)).toBeLessThanOrEqual(30);
  }),
);

it.effect("asks a computer that stays off as rarely as before once ten minutes are over", () =>
  Effect.gen(function* () {
    const line = yield* makeLine;
    yield* TestClock.adjust("1 minute");
    line.refuseWith(LINE_GONE);
    yield* line.cut;
    expect(yield* line.triesDuring("10 minutes")).toBeLessThanOrEqual(45);
    yield* TestClock.adjust("10 minutes");
    // Every 150 to 300 seconds.
    expect(yield* line.triesDuring("24 hours")).toBeLessThanOrEqual(576);
  }),
);

it.effect("does not stay on short waits for a host that drops every session", () =>
  Effect.gen(function* () {
    const line = yield* makeLine;
    let connectedFor = 0;
    let lastHalfHour = 0;
    for (let second = 0; second < 3_600; second += 1) {
      const tries = yield* line.triesDuring("1 second");
      if (second >= 1_800) lastHalfHour += tries;
      connectedFor = (yield* line.connected) ? connectedFor + 1 : 0;
      if (connectedFor < 20) continue;
      // The first loss is mended within the same second, so the count starts again here.
      connectedFor = 0;
      yield* line.cut;
    }
    expect(lastHalfHour).toBeGreaterThan(0);
    expect(lastHalfHour).toBeLessThanOrEqual(12);
  }),
);

it.effect.each(["relay", "host"] as const)(
  "keeps the long waits when the %s asks for fewer",
  (from) =>
    Effect.gen(function* () {
      const line = yield* makeLine;
      yield* TestClock.adjust("1 minute");
      line.refuseWith(TOO_MANY[from]);
      yield* line.cut;
      expect(yield* line.triesDuring("10 minutes")).toBeLessThanOrEqual(12);
    }),
);
