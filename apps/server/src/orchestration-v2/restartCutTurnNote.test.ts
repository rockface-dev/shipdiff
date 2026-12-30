import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { CUT_TURN_NOTE, restartCutTurnNote } from "./restartCutTurnNote.ts";

const { layerAll } = makePersistenceLayers();
const threadId = ThreadId.make("thread");
const cutId = RunId.make("cut");
const againId = RunId.make("again");
const thread = makeThread(threadId, DateTime.makeUnsafe(0));

interface Given {
  readonly cut: string;
  readonly expected: string;
  readonly createdBy?: "user";
  readonly asked?: string;
  /** The turn that was cut, and another one after it. */
  readonly run?: Partial<OrchestrationV2Run>;
  readonly later?: Partial<OrchestrationV2Run>;
  readonly stopped?: true;
  readonly settingOff?: true;
  readonly job?: "none" | "given up" | "ended" | "unreadable" | "of the later turn";
}

const failedToStart = { status: "failed", startedAt: null } as const;
const goesOn = { restartContinuationOfRunId: cutId };
const lostWork = [{ kind: "subagent", label: "review" }] as const;

it.effect.each<Given>([
  { cut: "waits to go on", expected: CUT_TURN_NOTE },
  { cut: "waits, but a person wrote", createdBy: "user", expected: "" },
  { cut: "went on already", later: goesOn, expected: "" },
  {
    cut: "failed to go on, and tries again later",
    later: { ...goesOn, ...failedToStart },
    job: "of the later turn",
    expected: CUT_TURN_NOTE,
  },
  {
    cut: "had ended, and only its lost work failed to go on",
    run: { status: "completed", restartCancelledBackgroundWork: lostWork },
    later: { ...goesOn, ...failedToStart },
    job: "of the later turn",
    expected: "",
  },
  { cut: "is older than a turn that never got its workspace", later: failedToStart, expected: "" },
  {
    cut: "ran with another provider",
    run: { providerInstanceId: ProviderInstanceId.make("other") },
    expected: "",
  },
  { cut: "was given up", job: "given up", expected: "" },
  { cut: "had a reason of its own not to go on", job: "ended", expected: "" },
  { cut: "had the setting off at the restart", job: "none", expected: "" },
  { cut: "has the setting off now", settingOff: true, expected: "" },
  { cut: "was stopped by a person", stopped: true, expected: "" },
  { cut: "was a /compact", asked: "/compact", expected: "" },
  { cut: "has a job that this build cannot read", job: "unreadable", expected: "" },
])("a message tells of the cut turn only if that would go on: it $cut", (given) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const add = Effect.fnUntraced(function* (
      id: RunId,
      ordinal: number,
      text: string,
      overrides: Partial<OrchestrationV2Run>,
      createdBy: "user" | "agent" = "user",
    ) {
      yield* TestClock.adjust("1 second");
      const now = yield* DateTime.now;
      const run = makeRun(threadId, id, now, { ordinal, completedAt: now, ...overrides });
      yield* sink.write({
        events: [
          runEvent(`run:${id}`, "run.created", run),
          messageUpdatedEvent(`message:${id}`, {
            id: MessageId.make(run.userMessageId),
            threadId,
            runId: id,
            nodeId: null,
            role: "user",
            text,
            attachments: [],
            streaming: false,
            createdBy,
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
          }),
        ],
      });
    });
    yield* sink.write({ events: [threadCreatedEvent("thread", thread)] });
    yield* add(cutId, 1, given.asked ?? "long job", { status: "cancelled", ...given.run });
    if (given.later !== undefined) yield* add(againId, 2, "go on", given.later);
    if (given.stopped === true) {
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          turnItemUpdatedEvent("stop", {
            id: TurnItemId.make("stop"),
            type: "run_interrupt_request",
            threadId,
            runId: cutId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: "Interrupt requested",
            message: "Stop",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          }),
        ],
      });
    }
    const sourceRunId = given.job === "of the later turn" ? againId : cutId;
    const effectId = `effect:restart-continuation:${sourceRunId}`;
    if (given.job !== "none")
      yield* outbox.enqueue([
        {
          id: effectId,
          commandId: CommandId.make("restart"),
          threadId,
          request: {
            type: "provider-runtime.continue",
            sourceRunId,
            processLossCount: given.job === "given up" ? 4 : 1,
          },
        },
      ]);
    if (given.job === "ended") {
      yield* outbox.claimNext({ workerId: "worker" });
      yield* outbox.succeed({ effectId, workerId: "worker" });
    }
    if (given.job === "unreadable")
      yield* sql`UPDATE orchestration_v2_effect_outbox SET payload_json = '{"type":"unknown"}'`;
    const messageRunId = RunId.make("message");
    yield* add(
      messageRunId,
      3,
      "the helper is done",
      { status: "starting", completedAt: null },
      given.createdBy ?? "agent",
    );

    // What the server has at hand when it starts the turn, no more.
    const projection = yield* projections.getTurnStartContext(threadId, messageRunId);
    const run = projection.runs.find(({ id }) => id === messageRunId)!;
    const note = yield* restartCutTurnNote({
      run,
      message: projection.messages.find(({ id }) => id === run.userMessageId)!,
      projection,
      outbox,
      projections,
      settings: yield* ServerSettings.ServerSettingsService,
    });
    assert.equal(note, given.expected);
  }).pipe(
    Effect.provide([
      Layer.fresh(layerAll),
      ServerSettings.layerTest({
        continueThreadsAfterServerUpdate: true,
        projectSettingsOverrides:
          given.settingOff === true
            ? { [thread.projectId!]: { continueThreadsAfterServerUpdate: false } }
            : {},
      }),
    ]),
    Effect.scoped,
    Effect.orDie,
  ),
);
