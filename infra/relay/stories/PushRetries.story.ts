import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import * as ApnsDeliveries from "../src/agentActivity/ApnsDeliveries.ts";
import { APNS_REFUSED_SPAN } from "../src/agentActivity/apnsOutcomes.ts";
import * as RelaySchema from "../src/persistence/schema.ts";
import * as Story from "../testkit/story/Story.ts";

const NO_CARDS = { liveActivitiesEnabled: false };
const refusal = (status: number, reason: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ reason }), { status, headers });

/** The queue as Cloudflare runs it: a job marked for a retry comes back at the next delivery. */
const makeQueue = () => {
  const pauses: Array<number | undefined> = [];
  /** With `silent`, Apple took the request and says nothing until the relay stops waiting. */
  const deliver = (silent?: Deferred.Deferred<void>) =>
    Story.do("the queue delivers what is due", (state) =>
      Effect.gen(function* () {
        const { apnsJobs } = state.ctx.queues;
        // The kit records the spans of web requests only, and the queue runs outside of them.
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            state.ctx.spans.push(span);
            return span;
          },
        });
        const messages = apnsJobs.splice(0).map((body) => ({
          body,
          retry: (options?: { readonly delaySeconds?: number }) => {
            pauses.push(options?.delaySeconds);
            apnsJobs.push(body);
          },
        }));
        const batch = yield* state.ctx
          .run(
            Effect.flatMap(ApnsDeliveries.ApnsDeliveries, (deliveries) =>
              deliveries.processBatch(Stream.fromIterable(messages)),
            ).pipe(Effect.withTracer(tracer)),
          )
          .pipe(Effect.forkChild({ startImmediately: true }));
        if (silent) {
          yield* Deferred.await(silent);
          yield* TestClock.adjust("11 seconds");
        }
        yield* Fiber.join(batch);
      }),
    );
  return { pauses, deliver };
};

const expectRows = (label: string, expected: ReadonlyArray<number | string | null>) =>
  Story.expect(label, ({ ctx }) =>
    Effect.promise(() => ctx.db.select().from(RelaySchema.relayDeliveryAttempts)).pipe(
      Effect.map((rows) => {
        expect(rows.map((row) => row.apnsStatus ?? row.transportError ?? row.apnsReason)).toEqual(
          expected,
        );
      }),
    ),
  );

const expectRequests = (label: string, count: number) =>
  Story.expect(label, ({ ctx }) => {
    expect(ctx.http.apnsRequests).toHaveLength(count);
  });

/** Apple is down for four tries and takes the fifth, four minutes after the first. */
const lateSuccess = (queue: ReturnType<typeof makeQueue>) => [
  Story.External.setApnsResponder(() => refusal(503, "ServiceUnavailable")),
  queue.deliver(),
  ...(["30 seconds", "30 seconds", "1 minute"] as const).flatMap((pause) => [
    Story.advance(pause),
    queue.deliver(),
  ]),
  Story.External.setApnsResponder(undefined),
  Story.advance("2 minutes"),
  queue.deliver(),
];

describe("Spec: a notification Apple did not take", () => {
  const alice = Story.User.ref("user_retries");
  const box = Story.Host.ref("env-retries");
  const phone = Story.Device.ios("phone", { preferences: NO_CARDS });
  const asked = [
    Story.User.link(alice, box, { managedTunnelsEnabled: false }),
    Story.User.registerDevice(alice, phone),
    Story.ok(),
    Story.Host.publishActivity(box, "thread-1", { phase: "waiting_for_input" }),
    Story.ok(),
  ];

  it.effect("comes again until Apple takes it, and then not once more", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-retry" })(
      ...asked,
      Story.External.setApnsResponder(() => refusal(503, "ServiceUnavailable")),
      queue.deliver(),
      Story.advance("30 seconds"),
      queue.deliver(),
      Story.External.setApnsResponder(undefined),
      Story.advance("30 seconds"),
      queue.deliver(),
      Story.expect("the same notification each time, in longer pauses", ({ ctx }) => {
        expect(queue.pauses).toEqual([30, 30]);
        expect(ctx.queues.apnsJobs).toEqual([]);
        const ids = ctx.http.apnsRequests.map((request) => [
          request.headers["apns-id"],
          request.headers["apns-collapse-id"],
        ]);
        expect(ids).toHaveLength(3);
        expect(ids[0]?.[0]).toMatch(/^[0-9a-f-]{36}$/);
        expect(new Set(ids.flat()).size).toBe(1);
      }),
      expectRows("Apple's yes is recorded", [200]),
    );
  });

  it.effect("is given up before the job runs out, so that nothing is kept as a dead letter", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-retry-end" })(
      ...asked,
      Story.External.setApnsResponder(() => refusal(500, "InternalServerError")),
      queue.deliver(),
      ...(["30 seconds", "30 seconds", "1 minute", "2 minutes", "4 minutes"] as const).flatMap(
        (pause) => [Story.advance(pause), queue.deliver()],
      ),
      Story.expect("five more tries, each after a longer pause", ({ ctx }) => {
        expect(queue.pauses).toEqual([30, 30, 60, 120, 240]);
        expect(ctx.http.apnsRequests).toHaveLength(6);
        expect(ctx.queues.apnsJobs).toEqual([]);
      }),
      expectRows("Apple's last answer is recorded", [500]),
    );
  });

  it.effect("does not ring for a question that was answered meanwhile", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-retry-answered" })(
      ...asked,
      Story.External.setApnsResponder(() => refusal(503, "Shutdown")),
      queue.deliver(),
      Story.External.setApnsResponder(undefined),
      Story.advance("10 seconds"),
      Story.Host.publishActivity(box, "thread-1", { phase: "running" }),
      Story.ok(),
      Story.advance("20 seconds"),
      queue.deliver(),
      expectRequests("only the first try reached Apple", 1),
    );
  });

  it.effect("waits as long as Apple asks, and not longer than the job lives", () => {
    const queue = makeQueue();
    let retryAfter = "120";
    return Story.make({ name: "push-retry-after" })(
      ...asked,
      Story.External.setApnsResponder(() =>
        refusal(429, "TooManyRequests", { "retry-after": retryAfter }),
      ),
      queue.deliver(),
      Story.do("Apple asks for an hour", () => {
        retryAfter = "3600";
      }),
      Story.advance("2 minutes"),
      queue.deliver(),
      Story.expect("one pause of two minutes, then none", ({ ctx }) => {
        expect(queue.pauses).toEqual([120]);
        expect(ctx.queues.apnsJobs).toEqual([]);
      }),
      expectRows("the refusal is recorded", [429]),
    );
  });

  it.effect("a result still rings when Apple takes it only after minutes", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-retry-result" })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      Story.User.registerDevice(alice, phone),
      Story.ok(),
      Story.Host.publishActivity(box, "thread-1"),
      Story.ok(),
      queue.deliver(),
      Story.External.clearRecorded("apns"),
      Story.Host.publishActivity(box, "thread-1", { phase: "completed" }),
      Story.ok(),
      ...lateSuccess(queue),
      Story.expect("the fifth try, four minutes later, has its sound", ({ ctx }) => {
        expect(queue.pauses).toEqual([30, 30, 60, 120]);
        expect(ctx.http.apnsRequests).toHaveLength(5);
        expect(ctx.http.apnsRequests.at(-1)?.bodyText).toContain('"sound"');
      }),
      expectRows("Apple's yes is recorded", [200]),
    );
  });

  it.effect("a try that comes after the job's ten minutes ends it, and nothing failed", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-expired" })(
      ...asked,
      Story.External.setApnsResponder(() => refusal(503, "ServiceUnavailable")),
      queue.deliver(),
      Story.External.clearRecorded("spans"),
      Story.advance("10 minutes"),
      queue.deliver(),
      expectRequests("only the first try reached Apple", 1),
      Story.expect("the queue is empty and the alert sees no failure", ({ ctx }) => {
        expect(ctx.queues.apnsJobs).toEqual([]);
        const jobs = ctx.spans.filter(
          (span) => span.name === "relay.apns_deliveries.process_signed_job",
        );
        expect(
          jobs.map((span) => span.status._tag === "Ended" && Exit.isSuccess(span.status.exit)),
        ).toEqual([true]);
      }),
    );
  });

  it.effect("is not sent again when Apple may have it: no answer came", () => {
    const queue = makeQueue();
    const taken = Deferred.makeUnsafe<void>();
    return Story.make({ name: "push-timeout" })(
      ...asked,
      Story.External.setApnsResponder(() => {
        Deferred.doneUnsafe(taken, Exit.void);
        return Effect.never;
      }),
      queue.deliver(taken),
      expectRequests("one request", 1),
      Story.expect("no second one is planned", ({ ctx }) => {
        expect(queue.pauses).toEqual([]);
        expect(ctx.queues.apnsJobs).toEqual([]);
      }),
    );
  });

  const cardPhone = Story.Device.ios("card-phone");
  const rings = (requests: ReadonlyArray<{ readonly bodyText: string }>) =>
    requests.map((request) => request.bodyText.includes('"alert"'));
  const hold = Story.do("hold the queued job back", (state) => {
    state.lastApnsBatch = state.ctx.queues.apnsJobs.splice(0);
  });
  const release = Story.do("the held job is due", (state) => {
    state.ctx.queues.apnsJobs.push(...state.lastApnsBatch);
  });
  /** A card on the lock screen that shows these threads at work. */
  const cardWith = (queue: ReturnType<typeof makeQueue>, ...threads: ReadonlyArray<string>) => [
    Story.User.link(alice, box, { managedTunnelsEnabled: false }),
    Story.User.registerDevice(alice, cardPhone),
    Story.ok(),
    ...threads.flatMap((thread) => [Story.Host.publishActivity(box, thread), Story.ok()]),
    Story.User.registerLiveActivity(alice, cardPhone, "card"),
    Story.ok(),
    queue.deliver(),
    Story.External.clearRecorded("apns"),
    Story.advance("20 seconds"),
  ];

  it.effect("an older card stays away when a finished thread has left the newer one", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-older-card" })(
      ...cardWith(queue, "thread-1", "thread-2"),
      Story.Host.publishActivity(box, "thread-2", { phase: "completed" }),
      Story.ok(),
      queue.deliver(),
      Story.External.clearRecorded("apns"),

      Story.advance("14 minutes"),
      Story.Host.publishActivity(box, "thread-1", { phase: "waiting_for_input" }),
      Story.ok(),
      Story.External.setApnsResponder(() => refusal(503, "ServiceUnavailable")),
      queue.deliver(),
      Story.External.setApnsResponder(undefined),
      hold,
      Story.advance("2 minutes"),
      Story.Host.publishActivity(box, "thread-3", { phase: "waiting_for_input" }),
      Story.ok(),
      queue.deliver(),
      release,
      queue.deliver(),
      Story.expect("the last card Apple got still has both questions", ({ ctx }) => {
        expect(rings(ctx.http.apnsRequests)).toEqual([true, true]);
        expect(ctx.http.apnsRequests[0]?.bodyText).toContain("thread-2");
        expect(ctx.http.apnsRequests[1]?.bodyText).toContain("thread-3");
        expect(ctx.http.apnsRequests[1]?.bodyText).not.toContain("thread-2");
      }),
    );
  });

  it.effect("an older silent card that comes back stays away, a newer one never does", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-older-silent-card" })(
      ...cardWith(queue, "thread-1"),
      Story.Host.publishActivity(box, "thread-2"),
      Story.ok(),
      hold,
      Story.advance("1 second"),
      Story.Host.publishActivity(box, "thread-3", { phase: "waiting_for_input" }),
      Story.ok(),
      queue.deliver(),
      release,
      queue.deliver(),
      Story.expect("only the newer one was sent", ({ ctx }) => {
        expect(rings(ctx.http.apnsRequests)).toEqual([true]);
      }),
      Story.External.clearRecorded("apns"),

      Story.advance("20 seconds"),
      Story.Host.publishActivity(box, "thread-4"),
      Story.ok(),
      Story.advance("1 second"),
      Story.Host.publishActivity(box, "thread-5"),
      Story.ok(),
      Story.advance("5 seconds"),
      queue.deliver(),
      Story.expect(
        "both go out, though the second was queued before the first arrived",
        ({ ctx }) => {
          expect(rings(ctx.http.apnsRequests)).toEqual([false, false]);
          expect(ctx.http.apnsRequests[1]?.bodyText).toContain("thread-5");
        },
      ),
    );
  });

  it.effect("a card still rings for a result that Apple takes only after minutes", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-retry-card-result" })(
      ...cardWith(queue, "thread-1", "thread-2"),
      Story.Host.publishActivity(box, "thread-2", { phase: "completed" }),
      Story.ok(),
      ...lateSuccess(queue),
      Story.expect("every try rings, the last one too", ({ ctx }) => {
        expect(queue.pauses).toEqual([30, 30, 60, 120]);
        expect(rings(ctx.http.apnsRequests)).toEqual([true, true, true, true, true]);
      }),
    );
  });

  it.effect("a card that should ring comes again, unless a newer card shows the same", () => {
    const queue = makeQueue();
    return Story.make({ name: "push-retry-card" })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      Story.User.registerDevice(alice, cardPhone),
      Story.ok(),
      Story.Host.publishActivity(box, "thread-1"),
      Story.ok(),
      Story.User.registerLiveActivity(alice, cardPhone, "card"),
      Story.ok(),
      queue.deliver(),
      Story.External.clearRecorded("apns"),

      Story.advance("20 seconds"),
      Story.Host.publishActivity(box, "thread-1", { phase: "waiting_for_input" }),
      Story.ok(),
      Story.External.setApnsResponder(() => refusal(503, "ServiceUnavailable")),
      queue.deliver(),
      Story.External.setApnsResponder(undefined),
      Story.advance("30 seconds"),
      queue.deliver(),
      Story.expect("the second try rings", ({ ctx }) => {
        expect(rings(ctx.http.apnsRequests)).toEqual([true, true]);
      }),
      Story.External.clearRecorded("apns"),

      Story.Host.publishActivity(box, "thread-2", { phase: "waiting_for_approval" }),
      Story.ok(),
      Story.External.setApnsResponder(() => refusal(503, "ServiceUnavailable")),
      queue.deliver(),
      Story.External.setApnsResponder(undefined),
      hold,
      Story.advance("10 seconds"),
      Story.Host.publishActivity(box, "thread-3", { phase: "waiting_for_input" }),
      Story.ok(),
      queue.deliver(),
      release,
      Story.advance("20 seconds"),
      queue.deliver(),
      Story.expect("the newer card rang for both, the older one stays away", ({ ctx }) => {
        expect(rings(ctx.http.apnsRequests)).toEqual([true, true]);
        expect(ctx.http.apnsRequests.at(-1)?.bodyText).toContain("thread-3");
      }),
    );
  });
});

describe("Spec: Apple refuses the relay itself", () => {
  const alice = Story.User.ref("user_refused");
  const box = Story.Host.ref("env-refused");
  const outcome = (options: {
    readonly name: string;
    readonly answer: () => Response;
    readonly apsEnvironment?: "production";
    readonly alarm: boolean;
  }) => {
    const queue = makeQueue();
    const phone = Story.Device.ios("phone", {
      preferences: NO_CARDS,
      ...(options.apsEnvironment ? { apsEnvironment: options.apsEnvironment } : {}),
    });
    return Story.make({ name: options.name, recordSpans: true })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      Story.User.registerDevice(alice, phone),
      Story.ok(),
      Story.External.clearRecorded("spans"),
      Story.Host.publishActivity(box, "thread-1", {
        phase: "waiting_for_input",
        threadTitle: "Private title",
      }),
      Story.ok(),
      Story.External.setApnsResponder(options.answer),
      queue.deliver(),
      expectRequests("one request", 1),
      Story.expect(options.alarm ? "the alert sees it" : "no alarm", ({ ctx }) => {
        const failed = ctx.spans
          .filter((span) => span.status._tag === "Ended" && Exit.isFailure(span.status.exit))
          .map((span) => span.name);
        // Without this, "no alarm" would also hold when nothing is recorded.
        expect(ctx.spans.map((span) => span.name)).toContain(
          "relay.apns_deliveries.process_signed_job",
        );
        expect(failed.includes(APNS_REFUSED_SPAN)).toBe(options.alarm);
        expect(failed.includes("relay.apns_deliveries.process_signed_job")).toBe(options.alarm);
        expect(queue.pauses).toEqual([]);
        const recorded = ctx.spans
          .flatMap((span) => [
            ...Array.from(span.attributes.values(), String),
            ...(span.status._tag === "Ended" && Exit.isFailure(span.status.exit)
              ? [String(span.status.exit.cause)]
              : []),
          ])
          .join("\n");
        expect(recorded).not.toContain("Private title");
        expect(recorded).not.toContain("not Apple's word");
      }),
    );
  };

  for (const [status, reason] of [
    [403, "InvalidProviderToken"],
    [403, "ExpiredProviderToken"],
    [400, "TopicDisallowed"],
    [403, "not Apple's word"],
  ] as const) {
    it.effect(`${status} ${reason}: one is enough for the alert`, () =>
      outcome({ name: "refused", answer: () => refusal(status, reason), alarm: true }),
    );
  }

  for (const [status, reason] of [
    [410, "Unregistered"],
    [400, "BadDeviceToken"],
    [400, "DeviceTokenNotForTopic"],
    [413, "PayloadTooLarge"],
  ] as const) {
    it.effect(`${status} ${reason}: the phone's matter, no alarm`, () =>
      outcome({ name: "ordinary", answer: () => refusal(status, reason), alarm: false }),
    );
  }

  it.effect("a phone of the other environment is no alarm either", () =>
    outcome({
      name: "other-environment",
      apsEnvironment: "production",
      answer: () => refusal(403, "BadEnvironmentKeyIdInToken"),
      alarm: false,
    }),
  );
});
