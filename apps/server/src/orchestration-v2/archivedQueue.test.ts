import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for a queue"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerTest = ProviderReplayHarness.layerWithRegistry(
  { name: "archived-queue" },
  ProviderAdapterRegistry.layerFromAdapters([adapter]),
  { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
);

// Archive writes a run with delegated results a second time, to end its wait for them.
it.effect("a waiting message stays held when its run's delegated results are given up", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:archived-queue");
    const modelSelection = { instanceId, model: "gpt-5.1-codex" };
    const sender = { createdBy: "user", creationSource: "web" } as const;
    yield* orchestrator.dispatch({
      type: "thread.create",
      ...sender,
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make("project:archived-queue"),
      title: "Archived queue",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    for (const [id, mode] of [
      ["first", "defer_start"],
      ["waiting", "queue_after_active"],
    ] as const) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        ...sender,
        commandId: CommandId.make(id),
        threadId,
        messageId: MessageId.make(id),
        text: id,
        attachments: [],
        modelSelection,
        dispatchMode: { type: mode },
      });
    }
    const queued = (yield* orchestrator.getThreadProjection(threadId)).runs[1]!;
    assert.equal(queued.status, "queued");
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make("open-cohort"),
          type: "run.updated",
          threadId,
          runId: queued.id,
          occurredAt: yield* DateTime.now,
          payload: {
            ...queued,
            delegatedCompletion: { disposition: "open", nextGeneration: 1, delivery: null },
          },
        },
      ],
    });

    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive"),
      threadId,
    });
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[1]!;
    assert.equal(run.delegatedCompletion?.disposition, "disposed");
    assert.equal(run.status, "queued");
    assert.isTrue(run.queueHeld);
  }).pipe(Effect.provide(layerTest)),
);
