import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CheckpointId } from "@t3tools/contracts/baseSchemas";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as PortScanner from "../../preview/PortScanner.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import {
  ClaudeSdkFrames,
  claudeRunnerError,
  makeFakeClaudeQueryRunner,
  type FakeClaudeQueryOptions,
} from "./ClaudeQueryFake.ts";

const settings = Schema.decodeSync(ClaudeSettings)({});
const SESSION = "11111111-1111-4111-8111-111111111111";
const id = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const entry = (n: number, parent: number | null, role: "user" | "assistant", text: string) => ({
  type: role,
  uuid: id(n),
  parentUuid: parent === null ? null : id(parent),
  sessionId: SESSION,
  cwd: "/workspace",
  isSidechain: false,
  timestamp: "2026-12-01T00:00:00.000Z",
  message: { role, content: role === "user" ? text : [{ type: "text", text }] },
});

/** Two turns, a compaction and a turn after it, as Claude Code writes them. */
const transcript = [
  entry(1, null, "user", "first question"),
  // Text that only names a compaction is none.
  entry(2, 1, "assistant", 'first answer, "compact_boundary"'),
  entry(3, 2, "user", "second question"),
  entry(4, 3, "assistant", "second answer"),
  {
    ...entry(5, null, "user", ""),
    type: "system",
    subtype: "compact_boundary",
    message: undefined,
    content: "Conversation compacted",
    logicalParentUuid: id(4),
    compactMetadata: { trigger: "auto", preTokens: 1 },
  },
  { ...entry(6, 5, "user", "the summary"), isCompactSummary: true },
  entry(7, 6, "assistant", "last answer"),
]
  .map((line) => `${encode(line)}\n`)
  .join("");

const layer = Layer.mergeAll(
  AdapterHarness.testLayer(),
  ClaudeAdapter.makeLayerQueryRunner().pipe(
    Layer.provide(PortScanner.layerTest),
    Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);

/** A thread whose three turns are in the transcript, with the runner's real copy of a session. */
const makeThread = Effect.fnUntraced(function* (query: FakeClaudeQueryOptions = {}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { forkSession } = yield* ClaudeAdapter.ClaudeAgentSdkQueryRunner;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-rewind-" });
  const project = path.join(home, "projects", "-workspace");
  yield* fileSystem.makeDirectory(project, { recursive: true });
  yield* fileSystem.writeFileString(path.join(project, `${SESSION}.jsonl`), transcript);
  const { runner, controller } = yield* makeFakeClaudeQueryRunner({
    sessionId: SESSION,
    manual: true,
    onForkSession: forkSession,
    ...query,
  });
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    settings,
    environment: { CLAUDE_CONFIG_DIR: home },
    attachmentsDir: home,
    fileSystem,
    path,
    random: yield* SecureRandom.SecureRandom,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    queryRunner: runner,
    resolveSettings: async () => ({ effective: {}, provenance: {}, sources: [] }),
  });
  const harness = yield* AdapterHarness.open(adapter, {
    modelSelection: {
      instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
      model: "claude-sonnet-4-6",
    },
    cwd: "/workspace",
  });
  const thread = yield* harness.ensureThread({ title: "Rewound" });
  for (const reply of [2, 4, 7]) {
    const turn = yield* thread.startTurn("Go on.");
    yield* controller.emitAndWait(ClaudeSdkFrames.assistantText("answer", { uuid: id(reply) }));
    yield* controller.emitAndWait(ClaudeSdkFrames.result());
    yield* turn.awaitTerminal();
  }
  const rewindTo = (ordinal: number) =>
    thread.rollback({
      type: "provider_turn",
      checkpointId: CheckpointId.make(`cp-${ordinal}`),
      appRunOrdinal: ordinal,
      providerTurn: harness.providerTurns().findLast((turn) => turn.ordinal === ordinal)!,
      message: { ...AdapterHarness.turnMessage("Go on."), role: "user" },
    });
  const read = (session: string) =>
    fileSystem.readFileString(path.join(project, `${session}.jsonl`));
  return { controller, harness, thread, rewindTo, read, files: fileSystem.readDirectory(project) };
});

it.effect("goes on in a copy after a rewind to before a compaction, also a second time", () =>
  Effect.gen(function* () {
    const { controller, harness, thread, rewindTo, read } = yield* makeThread();
    yield* rewindTo(2);
    const turn = yield* thread.startTurn("Which questions?");
    const { resume, resumeSessionAt } = controller.latestOptions()!;
    assert.notEqual(resume, SESSION);
    assert.isUndefined(resumeSessionAt);
    const copy = yield* read(resume!);
    assert.include(copy, "second answer");
    assert.notInclude(copy, "the summary");
    assert.notInclude(copy, "last answer");
    assert.equal(yield* read(SESSION), transcript);

    yield* controller.emitAndWait(ClaudeSdkFrames.init({ session_id: resume }));
    // One step for a server that stops now: the id of the copy, and no message to resume at.
    const moved = yield* harness.awaitEventOf(
      "provider_thread.updated",
      ({ providerThread }) => providerThread.nativeThreadRef?.nativeId === resume,
    );
    assert.isNull(moved.providerThread.nativeConversationHeadRef);
    yield* controller.emitAndWait(ClaudeSdkFrames.assistantText("Two.", { sessionId: resume! }));
    yield* controller.emitAndWait(ClaudeSdkFrames.result({ sessionId: resume! }));
    yield* turn.awaitTerminal();
    assert.equal(thread.currentProviderThread().nativeThreadRef?.nativeId, resume);
    assert.isNull(thread.currentProviderThread().nativeConversationHeadRef);

    // The copy has no compaction, so Claude finds the first turn's own message in it.
    yield* rewindTo(1);
    yield* thread.startTurn("Which question?");
    const again = controller.latestOptions()!;
    assert.equal(again.resume, resume);
    const first = copy.split("\n").find((line) => line.includes("first answer"))!;
    assert.include(first, `"uuid":"${again.resumeSessionAt}"`);
  }).pipe(Effect.provide(layer)),
);

it.effect("stays in the session when Claude still loads the message", () =>
  Effect.gen(function* () {
    const { controller, thread, rewindTo, files } = yield* makeThread();
    yield* rewindTo(3);
    yield* thread.startTurn("Go on.");
    assert.equal(controller.latestOptions()?.resume, SESSION);
    assert.equal(controller.latestOptions()?.resumeSessionAt, id(7));
    assert.deepEqual(yield* files, [`${SESSION}.jsonl`]);
  }).pipe(Effect.provide(layer)),
);

it.effect("hands the thread to a new session when no copy can be made", () =>
  Effect.gen(function* () {
    const { controller, thread, rewindTo } = yield* makeThread({
      onForkSession: () => Effect.fail(claudeRunnerError("forkSession", "No space left.")),
    });
    yield* rewindTo(1);
    const turn = yield* thread.startTurn("Go on.");
    assert.equal(controller.latestOptions()?.resumeSessionAt, id(2));
    const refusal = `No message found with message.uuid of: ${id(2)}`;
    yield* controller.emitAndWait(
      ClaudeSdkFrames.result({
        subtype: "error_during_execution",
        isError: true,
        errors: [refusal],
      }),
    );
    const { failure, threadDisposition } = yield* turn.awaitTerminal();
    assert.include(failure?.message, "Send the message again to continue in a new Claude session");
    // The stored thread alone says so: nothing here tells this adapter that the process ended.
    assert.equal(threadDisposition, "broken");
    assert.equal(thread.currentProviderThread().status, "error");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(thread.resume())));
  }).pipe(Effect.provide(layer)),
);
