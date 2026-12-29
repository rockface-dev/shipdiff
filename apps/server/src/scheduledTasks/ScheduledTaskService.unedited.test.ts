import { expect, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ServerActivation } from "../serverActivation.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const form = {
  id: "task:unedited",
  requireExisting: true,
  title: "Review",
  prompt: "Review the open pull requests.",
  enabled: true,
  schedule: { type: "interval", everyMs: 3_600_000 },
  projectId: "project:unedited",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};
const UNEDITED = ["enabled", "runtimeMode"];

/** Saves `stored`, then what an open form sends after it; gives the task that stands. */
const afterForm = (stored: object, sent: object) =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    yield* service.upsert(yield* decodeInput({ ...form, requireExisting: false, ...stored }));
    const { task } = yield* service.upsert(yield* decodeInput({ ...form, ...sent }));
    return { title: task.title, enabled: task.enabled, runtimeMode: task.runtimeMode };
  }).pipe(
    Effect.provide(makeScheduledTaskServiceLayer({})),
    // The scheduler stays parked: only saves are looked at.
    Effect.provideService(ServerActivation, Effect.never),
  );

it.effect("a form saved late does not switch a task on or raise its access again", () =>
  Effect.gen(function* () {
    const offAndSupervised = { enabled: false, runtimeMode: "approval-required" };
    expect(yield* afterForm(offAndSupervised, { title: "New", unedited: UNEDITED })).toEqual({
      title: "New",
      ...offAndSupervised,
    });
    // What the user did change is saved, and only that.
    expect(yield* afterForm(offAndSupervised, { unedited: ["runtimeMode"] })).toMatchObject({
      enabled: true,
      runtimeMode: "approval-required",
    });
    expect(yield* afterForm(offAndSupervised, { unedited: ["enabled"] })).toMatchObject({
      enabled: false,
      runtimeMode: "full-access",
    });
  }),
);

it.effect("an unedited access mode can still lower the task's", () =>
  Effect.gen(function* () {
    const sent = { runtimeMode: "approval-required", unedited: UNEDITED };
    expect(yield* afterForm({}, sent)).toMatchObject({ runtimeMode: "approval-required" });
  }),
);

it.effect("a client that names nothing as unedited saves what it sends, as before", () =>
  Effect.gen(function* () {
    expect(yield* afterForm({ enabled: false, runtimeMode: "auto" }, {})).toMatchObject({
      enabled: true,
      runtimeMode: "full-access",
    });
  }),
);
