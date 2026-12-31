import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

import * as ApnsDeliveries from "../src/agentActivity/ApnsDeliveries.ts";
import { JOB_EXPIRED, lostPushJobs } from "../src/agentActivity/pushStandstill.ts";
import * as Story from "../testkit/story/Story.ts";

const TAKEN_UP = "relay.apns_deliveries.process_signed_job";

const deliver = Story.do("the queue delivers what it has", (state) => {
  // The kit records the spans of web requests only, and the queue runs outside of them.
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      state.ctx.spans.push(span);
      return span;
    },
  });
  const messages = state.ctx.queues.apnsJobs.splice(0).map((body) => ({ body }));
  return state.ctx.run(
    Effect.flatMap(ApnsDeliveries.ApnsDeliveries, (deliveries) =>
      deliveries.processBatch(Stream.fromIterable(messages)),
    ).pipe(Effect.withTracer(tracer)),
  );
});

const expectExpired = (label: string, expected: ReadonlyArray<unknown>) =>
  Story.expect(label, ({ ctx }) => {
    const jobs = ctx.spans.filter((span) => span.name === TAKEN_UP);
    expect(jobs.map((span) => span.attributes.get(JOB_EXPIRED))).toEqual(expected);
  });

describe("Spec: the alarm for push jobs that ran out", () => {
  it.effect("finds what was queued, what was taken up, and what came too late", () => {
    const alice = Story.User.ref("user_standstill");
    const box = Story.Host.ref("env-standstill");
    const withCard = Story.Device.ios("with-card");
    const without = Story.Device.ios("without", { preferences: { liveActivitiesEnabled: false } });
    return Story.make({ name: "push-standstill", recordSpans: true })(
      Story.User.link(alice, box, { managedTunnelsEnabled: false }),
      Story.User.registerDevice(alice, withCard),
      Story.ok(),
      Story.User.registerDevice(alice, without),
      Story.ok(),
      Story.User.registerLiveActivity(alice, withCard, "card"),
      Story.ok(),
      deliver,
      Story.External.clearRecorded("spans"),

      Story.Host.publishActivity(box, "thread-1", { phase: "waiting_for_input" }),
      Story.ok(),
      deliver,
      expectExpired("in time: neither job has the mark", [undefined, undefined]),
      Story.expect("the alarm looks for the names these spans really have", ({ ctx }) => {
        const asked = lostPushJobs("traces").match(/(?<=")relay\.[a-z_.]+(?=")/g) ?? [];
        const names = ctx.spans.map((span) => span.name);
        expect(new Set(asked).size).toBe(3);
        for (const name of asked) expect(names).toContain(name);
      }),

      Story.External.clearRecorded("spans"),
      Story.Host.publishActivity(box, "thread-2", { phase: "waiting_for_input" }),
      Story.ok(),
      Story.advance("11 minutes"),
      deliver,
      expectExpired("too late: both have it", [true, true]),
    );
  });
});
