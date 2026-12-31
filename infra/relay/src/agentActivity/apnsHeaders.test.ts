import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RelayAgentAwarenessPhase } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";

import { cardHeaders, notificationHeaders } from "./apnsHeaders.ts";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const NOW = 1_800_000_000;
const lasts = (headers: { readonly "apns-expiration": string }) =>
  Number(headers["apns-expiration"]) - NOW;

const cardOf = (...phases: ReadonlyArray<RelayAgentAwarenessPhase>) => ({
  title: "T3 Code",
  subtitle: "Agent work in progress",
  activeCount: phases.length,
  updatedAt: "2027-01-15T08:00:00.000Z",
  activities: phases.map((phase, index) => ({
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make(`thread-${index}`),
    projectTitle: "Project",
    threadTitle: "Thread",
    modelTitle: "Model",
    phase,
    status: "Status",
    updatedAt: "2027-01-15T08:00:00.000Z",
    deepLink: "/",
  })),
});

const ALERT = { title: "Thread", body: "Input: Project" };

describe("how long Apple keeps a message for a phone that is away", () => {
  it("a question lasts an hour, a result a quarter of one", () => {
    const notification = (phase?: RelayAgentAwarenessPhase) =>
      lasts(notificationHeaders({ sourceJobId: "job", notification: { phase } }, NOW));
    expect(notification("waiting_for_input")).toBe(HOUR);
    expect(notification("waiting_for_approval")).toBe(HOUR);
    expect(notification("completed")).toBe(15 * MINUTE);
    expect(notification("failed")).toBe(15 * MINUTE);
    expect(notification()).toBe(15 * MINUTE);
  });

  it("a card that rings lasts as long as a notification, a silent one until it is stale", () => {
    const card = (
      kind: "live_activity_update" | "live_activity_end",
      alert: typeof ALERT | null,
      aggregate: ReturnType<typeof cardOf> | null,
    ) => lasts(cardHeaders({ sourceJobId: "job", kind, alert, aggregate }, NOW));
    expect(card("live_activity_update", ALERT, cardOf("running", "waiting_for_input"))).toBe(HOUR);
    expect(card("live_activity_end", ALERT, cardOf("completed"))).toBe(15 * MINUTE);
    expect(card("live_activity_update", null, cardOf("running"))).toBe(10 * MINUTE);
    expect(card("live_activity_end", null, cardOf("completed"))).toBe(8 * HOUR);
    expect(card("live_activity_end", null, null)).toBe(8 * HOUR);
  });

  it("a computer with a wrong clock cannot make Apple refuse the date", () => {
    const wrong = cardOf("waiting_for_input");
    const lastsFrom = (updatedAt: string) =>
      lasts(
        cardHeaders(
          {
            sourceJobId: "job",
            kind: "live_activity_update",
            alert: null,
            aggregate: {
              ...wrong,
              activities: wrong.activities.map((row) => ({ ...row, updatedAt })),
            },
          },
          NOW,
        ),
      );
    expect(lastsFrom("9999-12-31T23:59:59.000Z")).toBe(24 * HOUR);
    expect(lastsFrom("1970-01-01T00:00:00.000Z")).toBe(10 * MINUTE);
  });
});
