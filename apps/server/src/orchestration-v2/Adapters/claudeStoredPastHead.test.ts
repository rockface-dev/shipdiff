import { assert, it } from "@effect/vitest";
import { CheckpointId, ProviderSessionId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { ClaudeSdkFrames as F, makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";

const settings = Schema.decodeSync(ClaudeSettings)({});
const kept = "aaaaaaaa-0000-4000-8000-000000000001";
const messageStart = { type: "message_start", message: { id: "msg_next", usage: {} } };

it.effect.each([
  { stopped: "before Claude has the prompt", frame: undefined, pin: kept },
  {
    stopped: "while a subagent answers",
    frame: F.streamDelta(messageStart, { parentToolUseId: "toolu_agent" }),
    pin: kept,
  },
  { stopped: "while Claude waits for an answer", frame: F.status("requesting"), pin: undefined },
  { stopped: "as the answer begins", frame: F.streamDelta(messageStart), pin: undefined },
  { stopped: "after an answer", frame: F.assistantText("Working on it."), pin: undefined },
  {
    stopped: "after a compaction",
    frame: F.compactBoundary({ trigger: "auto", pre_tokens: 1500, post_tokens: 400 }),
    pin: undefined,
  },
])("a server that stops $stopped in the first turn after a rewind", ({ frame, pin }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-pin-" });
    const { runner, controller } = yield* makeFakeClaudeQueryRunner({ manual: true });
    const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
      instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
      settings,
      environment: { CLAUDE_CONFIG_DIR: home },
      attachmentsDir: home,
      fileSystem,
      path: yield* Path.Path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      queryRunner: runner,
      resolveSettings: async () => ({ effective: {}, provenance: {}, sources: [] }),
    });
    const open = (session: string) =>
      AdapterHarness.open(adapter, {
        providerSessionId: ProviderSessionId.make(session),
        modelSelection: {
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          model: "claude-sonnet-4-6",
        },
        cwd: "/workspace",
      });

    let stored: OrchestrationV2ProviderThread | undefined;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* open("before the stop");
        const thread = yield* harness.ensureThread();
        for (const uuid of [kept, "aaaaaaaa-0000-4000-8000-000000000002"]) {
          const turn = yield* thread.startTurn("Go on.");
          yield* controller.emitAndWait(F.assistantText("Done.", { uuid }));
          yield* controller.emitAndWait(F.result());
          yield* turn.awaitTerminal();
        }
        yield* thread.rollback({
          type: "provider_turn",
          checkpointId: CheckpointId.make("cp-1"),
          appRunOrdinal: 1,
          providerTurn: harness.providerTurns().find((turn) => turn.ordinal === 1)!,
          message: { ...AdapterHarness.turnMessage("Go on."), role: "user" },
        });
        yield* thread.startTurn("Do it another way.");
        assert.equal(controller.latestOptions()?.resumeSessionAt, kept);
        if (frame !== undefined) yield* controller.emitAndWait(frame);
        yield* TestClock.adjust("1 second");
        // What the database holds when the server stops now.
        stored = thread.currentProviderThread();
      }),
    );

    assert.equal(stored?.nativeConversationHeadRef?.nativeId, pin);
  }).pipe(Effect.provide(AdapterHarness.testLayer())),
);
