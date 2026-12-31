import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import { ClaudeSettings, CodexSettings } from "@t3tools/contracts/settings";
import {
  type AcpAdapterRuntimeInput,
  AcpProviderCapabilities,
  makeAcpAdapter,
} from "@t3tools/provider-acp/server/adapter";
import {
  acpApprovalFileChange,
  acpRequestFileChange,
  approvalFileChange,
} from "@t3tools/provider-acp/server/approvalFileChange";
import { parseSessionUpdateEvent } from "@t3tools/provider-acp/server/runtimeModel";
import { type FakeAcpRuntimeController, makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import { FxSettings } from "@t3tools/provider-fx/settings";
import { makeFxAdapter } from "@t3tools/provider-fx/testing";
import { KiroSettings } from "@t3tools/provider-kiro/settings";
import { makeKiroAdapter } from "@t3tools/provider-kiro/testing";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { decodeProviderReplayNdjson } from "@t3tools/provider-testing/replayTranscript";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ClaudeAdapter from "./Adapters/ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./Adapters/ClaudeQueryFake.ts";
import * as CodexAdapter from "./Adapters/CodexAdapter.ts";
import { CODEX_DEFAULT_INSTANCE_ID } from "./Adapters/CodexAdapterSupport.ts";
import { type FakeCodexClientOptions, makeFakeCodexClient } from "./Adapters/CodexFakeClient.ts";
import {
  approvalItemForStorage,
  claudeApprovalFileChange,
  codexApprovalFileChange,
  withoutApprovalFileChange,
} from "./approvalFileChange.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { ServerConfig } from "../config.ts";
import {
  normalizeAntigravitySessionUpdate,
  normalizeAntigravityToolCall,
} from "../provider/acp/AntigravityProtocol.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CodexSampleUsage from "../usage/CodexSampleUsage.ts";
import { projectTurnItemForWire } from "./WireProjection.ts";
import {
  makeThread,
  makeTurnItem,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { makeReplayServerConfig } from "../../testkit/ProviderReplayHarness.ts";

const change = (tool: string, toolInput: Record<string, unknown>) =>
  claudeApprovalFileChange(tool, toolInput).fileChange;

const DEFAULT_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const DEFAULT_FX_SETTINGS = Schema.decodeSync(FxSettings)({});
const DEFAULT_KIRO_SETTINGS = Schema.decodeSync(KiroSettings)({});
const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

const makeSupervisedThread = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const claude = yield* makeFakeClaudeQueryRunner({ manual: true });
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    settings: DEFAULT_SETTINGS,
    environment: {},
    attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-approval-change-" }),
    fileSystem,
    path: yield* Path.Path,
    random: yield* SecureRandom.SecureRandom,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    queryRunner: claude.runner,
    resolveSettings: async () => ({ effective: {}, provenance: {}, sources: [] }),
    continuationRequests: { offer: () => Effect.void },
  });
  const harness = yield* AdapterHarness.open(adapter, {
    modelSelection: {
      instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
      model: "claude-sonnet-4-6",
    },
    runtimePolicy: { runtimeMode: "approval-required" },
  });
  const thread = yield* harness.ensureThread();
  yield* thread.startTurn("Change the notes.");
  return { harness, claude: claude.controller };
});

const isFileChange = Schema.is(ProviderApprovalFileChange);
const MARK = "@@ … @@";

/** What is wrong with the cut of an approval that adds these files, if anything is. */
function wrongCut(files: ReadonlyArray<{ readonly path: string; readonly diff: string }>) {
  const headings = files.map(
    ({ path }, index) => `@@ ${index + 1}/${files.length} write ${path} @@`,
  );
  const starts: number[] = [];
  let whole = "";
  for (const [index, { diff }] of files.entries()) {
    starts.push(whole.length);
    whole += `${headings[index]}\n${diff === "" ? "" : `+${diff.replaceAll("\n", "\n+")}\n`}`;
  }
  whole = whole.slice(0, -1);
  const { fileChange } = codexApprovalFileChange(
    files.map((file) => ({ ...file, kind: { type: "add" } })),
  );
  if (fileChange === undefined) return "no change";
  if (!isFileChange(fileChange)) return "refused by the schema";
  const { text, cut } = fileChange;
  if (cut === undefined) return text === whole ? undefined : "not whole";
  if (!Number.isInteger(cut.hidden) || cut.hidden < 1) return `hidden ${cut.hidden}`;

  const said = (line: string) => line.startsWith("+") || line === MARK || headings.includes(line);
  if (!text.replace(/\n$/u, "").split("\n").every(said)) return "part of a heading above";
  if (!cut.end.split("\n").every(said)) return "part of a heading below";
  const repeated = headings.find((heading) => cut.end.startsWith(`${heading}\n${MARK}\n`));
  const end = cut.end
    .slice(repeated === undefined ? 0 : repeated.length + MARK.length + 2)
    .replace(/^\+…/u, "");
  if (!whole.startsWith(text) || !whole.endsWith(end)) return "other text";
  if (text.length + cut.hidden + end.length !== whole.length) return "wrong sum";
  if (/[\uD800-\uDBFF]$/u.test(text) || /^[\uDC00-\uDFFF]/u.test(end)) return "half a character";

  const owner = headings[starts.findLastIndex((start) => start <= whole.length - end.length)]!;
  const above =
    repeated ??
    (end.startsWith(`${owner}\n`) || end === owner
      ? owner
      : headings.findLast((heading) => `${text}\n`.includes(`${heading}\n`)));
  return above === owner ? undefined : "the end belongs to another file";
}

/** The change each approval carries, as a client reads it, by the id the agent gave the request. */
const shownChanges = (harness: AdapterHarness.AdapterHarness) =>
  Object.fromEntries(
    harness.turnItems().flatMap((item) => {
      const shown = decodeItem(projectTurnItemForWire(item));
      return shown.type === "approval_request"
        ? [[shown.nativeItemRef?.nativeId, shown.fileChange?.text]]
        : [];
    }),
  );

type ShownCard = readonly [
  names: string | undefined,
  lines: string | undefined,
  note: string | undefined,
];

/** Of files outside the thread's folder, as these are: that is said also where no line is shown. */
const UNSHOWN = ["", "unshown"] as const;

/** What each approval shows, by the id the agent gave the request. */
const shownCards = (harness: AdapterHarness.AdapterHarness): Record<string, ShownCard> =>
  Object.fromEntries(
    harness.turnItems().flatMap((item) => {
      const shown = decodeItem(projectTurnItemForWire(item));
      return shown.type === "approval_request"
        ? [
            [
              shown.nativeItemRef?.nativeId ?? "",
              [shown.prompt, shown.fileChange?.text, shown.fileChange?.note],
            ] as const,
          ]
        : [];
    }),
  );

const makeSupervisedCodex = Effect.fnUntraced(function* (options: FakeCodexClientOptions) {
  const fake = yield* makeFakeCodexClient(options);
  const serverConfig = yield* makeReplayServerConfig("approval-change").pipe(Effect.orDie);
  const adapter = yield* CodexAdapter.makeCodexAdapter({
    instanceId: CODEX_DEFAULT_INSTANCE_ID,
    settings: DEFAULT_CODEX_SETTINGS,
    environment: {},
    clientFactory: { open: () => Effect.succeed(fake.client) },
    digest: yield* Digest.Digest,
    fileSystem: yield* FileSystem.FileSystem,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    serverConfig,
    sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
      Effect.provide(CodexSampleUsage.layer),
      Effect.provideService(ServerConfig, serverConfig),
    ),
  });
  const harness = yield* AdapterHarness.open(adapter, {
    modelSelection: { instanceId: CODEX_DEFAULT_INSTANCE_ID, model: "gpt-5.4" },
    runtimePolicy: { runtimeMode: "approval-required" },
  });
  const turn = yield* (yield* harness.ensureThread()).startTurn("Change the files.");
  return { harness, turn };
});

/** Waits until this many approvals are asked for. */
const awaitRequests = Effect.fnUntraced(function* (turn: AdapterHarness.TurnHandle, count: number) {
  const seen = new Set<RuntimeRequestId>();
  while (seen.size < count) {
    seen.add((yield* turn.awaitRequest((request) => !seen.has(request.id))).id);
  }
});

const ANSWERS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
] as const;

/** Answers each request of a turn as it comes, and gives what its card said until then. */
const answerEach = Effect.fnUntraced(function* (
  harness: AdapterHarness.AdapterHarness,
  count: number,
) {
  const turn = yield* (yield* harness.ensureThread()).startTurn("Change the files.");
  const seen = new Set<RuntimeRequestId>();
  for (let index = 0; index < count; index += 1) {
    const { id } = yield* turn.awaitRequest((request) => !seen.has(request.id));
    seen.add(id);
    yield* harness.awaitEventOf(
      "turn_item.updated",
      ({ turnItem }) => turnItem.type === "approval_request" && turnItem.requestId === id,
    );
    yield* turn.respond({ requestId: id, decision: "accept" });
  }
  yield* turn.awaitTerminal();
  return shownCards(harness);
});

interface RecordedFrame {
  readonly kind: "request" | "response" | "notification";
  readonly method: string;
  readonly params?: unknown;
  readonly result?: unknown;
}

/** Plays what a real agent sent, in its order, through that agent's own adapter. */
const playRecording = Effect.fnUntraced(function* (agent: "fx" | "kiro", file: string) {
  const path = yield* Path.Path;
  const recorded = yield* (yield* FileSystem.FileSystem).readFileString(
    yield* path.fromFileUrl(new URL(`../../testkit/fixtures/${file}`, import.meta.url)),
  );
  const { entries } = yield* decodeProviderReplayNdjson(recorded.replaceAll("<workspace>", "/w"));
  const sent = entries.flatMap((entry) =>
    entry.type === "emit_inbound" ? [entry.frame as RecordedFrame] : [],
  );
  const result = (method: string) => sent.find((frame) => frame.method === method)?.result;
  const { configOptions } = result("session/new") as EffectAcpSchema.NewSessionResponse;
  const requests = sent.filter(({ method }) => method === "session/request_permission");
  const onPrompt = (controller: FakeAcpRuntimeController) =>
    Effect.gen(function* () {
      for (const { method, params } of sent) {
        if (method === "session/update") {
          const { update } = params as EffectAcpSchema.SessionNotification;
          if (update.sessionUpdate.startsWith("tool_call")) {
            yield* controller.emitSessionUpdate(update);
          }
        } else if (method === "session/request_permission") {
          yield* controller.requestPermission({
            ...(params as EffectAcpSchema.RequestPermissionRequest),
            sessionId: controller.sessionId,
          });
        }
      }
      return { stopReason: "end_turn" as const };
    });
  const options = {
    instanceId: ProviderInstanceId.make(`${agent}-recorded`),
    environment: {},
    selfInvocation: yield* resolveSelfInvocation(),
    makeRuntime: (runtimeInput: AcpAdapterRuntimeInput) =>
      makeFakeAcpRuntime({
        initializeResult: result("initialize") as EffectAcpSchema.InitializeResponse,
        configOptions: configOptions ?? [],
        onPrompt: (_prompt, _options, controller) => onPrompt(controller),
      }).pipe(Effect.map((fake) => fake.attach(runtimeInput))),
  };
  const adapter =
    agent === "fx"
      ? yield* makeFxAdapter({ ...options, settings: DEFAULT_FX_SETTINGS })
      : yield* makeKiroAdapter({ ...options, settings: DEFAULT_KIRO_SETTINGS });
  const harness = yield* AdapterHarness.open(adapter, {
    modelSelection: { instanceId: options.instanceId, model: "default" },
    runtimePolicy: { runtimeMode: "approval-required" },
  });
  return Object.values(yield* answerEach(harness, requests.length));
});

const codexUpdate: CodexSchema.V2FileUpdateChange = {
  path: "/w/b.ts",
  kind: { type: "update", move_path: null },
  diff: "@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n",
};
const codexMove: CodexSchema.V2FileUpdateChange = {
  path: "/w/c.ts",
  kind: { type: "update", move_path: "/w/d.ts" },
  diff: "@@ -1 +1 @@\n-c\n+d\n\n\nMoved to: /w/d.ts",
};
const codexDelete: CodexSchema.V2FileUpdateChange = {
  path: "/w/e.ts",
  kind: { type: "delete" },
  diff: "gone",
};

const acpEdit = { type: "diff", path: "/w/a.ts", oldText: "one\ntwo", newText: "one\n2" } as const;
const acpNew = { type: "diff", path: "/w/new.ts", oldText: null, newText: "new" } as const;

describe("a file change approval", () => {
  it.effect("carries what Codex proposed in the item the request names, and nothing else", () =>
    Effect.gen(function* () {
      const { harness, turn } = yield* makeSupervisedCodex({
        onTurnStart: ({ threadId, turnId, controller }) =>
          Effect.gen(function* () {
            const start = (id: string, changes: ReadonlyArray<CodexSchema.V2FileUpdateChange>) =>
              controller.emitItem({
                phase: "started",
                threadId,
                turnId,
                item: { type: "fileChange", id, status: "inProgress", changes },
              });
            yield* start("several", [codexUpdate, codexMove, codexDelete]);
            yield* start("corrected", [codexDelete]);
            yield* start("corrected", [codexUpdate]);
            // Each waits for its answer in a fiber of its own, so all three wait at once.
            for (const itemId of ["never-started", "corrected", "several"]) {
              yield* controller.schedule(
                controller.sendServerRequest("item/fileChange/requestApproval", {
                  threadId,
                  turnId,
                  itemId,
                  startedAtMs: 1790297014297,
                  reason: null,
                  grantRoot: null,
                }),
              );
            }
          }),
      });
      yield* awaitRequests(turn, 3);
      assert.deepEqual(shownChanges(harness), {
        "never-started": undefined,
        corrected: "@@ -1,3 +1,3 @@\n one\n-two\n+2\n three",
        several: [
          "@@ 1/3 update /w/b.ts @@",
          "@@ -1,3 +1,3 @@\n one\n-two\n+2\n three",
          "@@ 2/3 update /w/c.ts -> /w/d.ts @@",
          "@@ -1 +1 @@\n-c\n+d",
          "@@ 3/3 delete /w/e.ts @@\n-gone",
        ].join("\n"),
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest())),
    ),
  );

  it.effect("shows what Codex made of a change before it asked", () =>
    Effect.gen(function* () {
      const { harness, turn } = yield* makeSupervisedCodex({
        onTurnStart: ({ threadId, turnId, controller }) =>
          Effect.gen(function* () {
            const start = (id: string, ...changes: ReadonlyArray<CodexSchema.V2FileUpdateChange>) =>
              controller.emitItem({
                phase: "started",
                threadId,
                turnId,
                item: { type: "fileChange", id, status: "inProgress", changes },
              });
            const update = (
              itemId: string,
              ...changes: ReadonlyArray<CodexSchema.V2FileUpdateChange>
            ) =>
              controller.emitNotification("item/fileChange/patchUpdated", {
                threadId,
                turnId,
                itemId,
                changes,
              });
            // Still being written: the item that starts brings all of it.
            yield* update("grown", codexDelete);
            yield* start("grown", codexUpdate);
            yield* update("grown", codexUpdate, codexMove);
            yield* update("grown", codexMove, codexDelete);
            yield* start("unreadable", codexUpdate);
            yield* update("unreadable", { ...codexUpdate, diff: "Binary files differ" });
            yield* update("never-started", codexDelete);
            yield* start("broken-name", { ...codexDelete, path: "/w/e\n+x.ts" });
            for (const itemId of ["grown", "unreadable", "never-started", "broken-name"]) {
              yield* controller.schedule(
                controller.sendServerRequest("item/fileChange/requestApproval", {
                  threadId,
                  turnId,
                  itemId,
                  startedAtMs: 1790297014297,
                  reason: null,
                  grantRoot: null,
                }),
              );
            }
          }),
      });
      yield* awaitRequests(turn, 4);
      assert.deepEqual(shownCards(harness), {
        grown: [
          "update /w/c.ts -> /w/d.ts\ndelete /w/e.ts",
          "@@ 1/2 update /w/c.ts -> /w/d.ts @@\n@@ -1 +1 @@\n-c\n+d\n@@ 2/2 delete /w/e.ts @@\n-gone",
          undefined,
        ],
        // No text is better than the old one.
        unreadable: ["update /w/b.ts", ...UNSHOWN],
        "never-started": [undefined, undefined, undefined],
        "broken-name": ["delete /w/e⏎+x.ts", "-gone", undefined],
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest())),
    ),
  );

  it.effect("shows what fx asks to write, as fx was recorded", () =>
    Effect.gen(function* () {
      const file = "tool_call_denied_write/fx_transcript.ndjson";
      assert.deepEqual(yield* playRecording("fx", file), [
        [
          ".claude-denied-write.txt",
          "@@ write .claude-denied-write.txt @@\n+approval fixture",
          undefined,
        ],
      ]);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  it.effect("shows at Kiro's review what it sent before, as Kiro was recorded", () =>
    Effect.gen(function* () {
      const file = "kiro_permission_modes/kiro_supervised_transcript.ndjson";
      const [first, review] = yield* playRecording("kiro", file);
      // At its first question Kiro has sent the change only in a form of its own.
      assert.deepEqual(first, ["/w/kiro-permission-probe.txt", ...UNSHOWN]);
      assert.deepEqual(review, [
        "/w/kiro-permission-probe.txt",
        "@@ write file:///w/kiro-permission-probe.txt @@\n+kiro permission probe",
        "earlier",
      ]);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  it("shows nothing at Kiro's review when one of its calls did not bring its change", () => {
    const path = "/w/a.ts";
    const call = (toolCallId: string, content?: ReadonlyArray<unknown>) =>
      [toolCallId, { toolCallId, data: { locations: [{ path }], content } }] as const;
    const first = call("first", [acpEdit]);
    const shown = (second: ReturnType<typeof call> | undefined, unread?: string) =>
      acpRequestFileChange({
        driver: "kiro",
        request: {
          sessionId: "session",
          toolCall: { toolCallId: "review", title: "Review changes" },
          options: ANSWERS,
          _meta: {
            kiro: {
              type: "turn_approval",
              files: ["first", "second"].map((toolCallId) => ({ path, toolCallId })),
            },
          },
        },
        named: { toolCallId: "review" },
        tools: new Map(second === undefined ? [first] : [first, second]),
        unread: (id) => id === unread,
        cwd: "/w",
      }).fileChange;
    // Both calls change the same file, so its name alone does not tell that one is missing.
    const second = call("second", [{ ...acpEdit, oldText: "a", newText: "b" }]);
    assert.include(shown(second)?.text, "-a\n+b");
    assert.equal(shown(second)?.note, "earlier");
    for (const missing of [shown(undefined), shown(call("second")), shown(second, "second")]) {
      assert.isNotOk(missing?.text);
    }
  });

  it("shows no lines of a change that this server stored only in part", () => {
    const path = "/w/a.ts";
    // Through all that Antigravity's updates go through before they are stored.
    const shown = (diff: { readonly oldText?: string; readonly newText: string }, sent = {}) => {
      const { events } = parseSessionUpdateEvent(
        normalizeAntigravitySessionUpdate({
          sessionId: "session",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "edit",
            title: "Edit a.ts",
            kind: "edit",
            status: "pending",
            locations: [{ path }],
            content: [{ type: "diff", path, ...diff }],
            ...sent,
          },
        }),
      );
      const event = events[0];
      assert(event?._tag === "ToolCallUpdated");
      const tool = normalizeAntigravityToolCall(event.toolCall, () => undefined);
      return acpRequestFileChange({
        driver: "antigravity",
        request: {
          sessionId: "session",
          toolCall: { toolCallId: "edit", title: "Edit a.ts" },
          options: ANSWERS,
        },
        named: { toolCallId: "edit", locations: [{ path }] },
        tools: new Map([["edit", tool]]),
        unread: () => false,
        cwd: "/w",
      }).fileChange;
    };
    const long = "a line of the file\n".repeat(1_100).slice(0, 20_000);
    const tooLong = { text: "", note: "too-long" } as const;
    assert.deepEqual(shown({ newText: "one" }), {
      text: "@@ write /w/a.ts @@\n+one",
      note: "earlier",
    });
    assert.deepEqual(shown({ newText: long }), tooLong);
    // Nor can its old text be looked for in the file.
    assert.deepEqual(shown({ oldText: long, newText: "one" }), { ...tooLong, disk: "unread" });
    // Its texts are whole, but what was stored says that a part is left out: not shown, and not "too long".
    const input = { TargetFile: path, TargetContent: "one", ReplacementContent: long };
    const omitted = shown({ oldText: "one", newText: "two" }, { rawInput: input });
    assert.deepInclude(omitted, { text: "", note: "unshown" });
  });

  it("shows a new or removed file of Codex whole, and no update it cannot read", () => {
    const shown = (change: CodexSchema.V2FileUpdateChange) =>
      codexApprovalFileChange([change]).fileChange?.text;
    // A file's own text may look like a patch.
    assert.equal(
      shown({ path: "/w/a", kind: { type: "add" }, diff: "--- a\n@@ x" }),
      "@@ write @@\n+--- a\n+@@ x",
    );
    assert.equal(shown({ path: "/w/a", kind: { type: "add" }, diff: "" }), "@@ write @@");
    assert.equal(
      codexApprovalFileChange([{ path: "/w/a", kind: { type: "add" }, diff: "x" }, codexDelete])
        .fileChange?.text,
      "@@ 1/2 write /w/a @@\n+x\n@@ 2/2 delete /w/e.ts @@\n-gone",
    );
    assert.equal(shown(codexDelete), "-gone");
    assert.equal(
      shown({ ...codexUpdate, diff: "--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b\n" }),
      "@@ -1 +1 @@\n-a\n+b",
    );
    // A move alone: the card names both paths, and nothing is missing.
    assert.deepEqual(
      codexApprovalFileChange([{ ...codexMove, diff: "\n\nMoved to: /w/d.ts" }]).fileChange,
      { text: "" },
    );
    assert.isUndefined(shown({ ...codexUpdate, diff: "" }));
    assert.deepEqual(codexApprovalFileChange([]), {});
    assert.isUndefined(shown({ ...codexUpdate, diff: "Binary files differ" }));
    // Codex ends a line at a lone carriage return too, which hides the added line in this one.
    assert.isUndefined(shown({ ...codexUpdate, diff: "@@ -1,2 +1,3 @@\n a\r+evil\r b\n" }));
    assert.equal(
      shown({ ...codexUpdate, diff: "@@ -1 +1 @@\n-a\r\n+b\r\n" }),
      "@@ -1 +1 @@\n-a\r\n+b\r",
    );
    assert.isUndefined(
      codexApprovalFileChange([codexDelete, { ...codexUpdate, diff: "Binary files differ" }])
        .fileChange,
    );
  });

  it.effect("carries the diffs an ACP agent sends in the request itself", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("acp-approval-change");
      const requests: ReadonlyArray<EffectAcpSchema.ToolCallUpdate> = [
        {
          toolCallId: "several",
          title: "Edit 2 files",
          kind: "edit",
          status: "pending",
          content: [
            { type: "content", content: { type: "text", text: "Two files." } },
            acpEdit,
            acpNew,
          ],
          locations: [{ path: "/w/a.ts", line: 2 }, { path: "file:///w/new.ts" }],
        },
        // Only the id: what an earlier update said of the call is shown as that.
        { toolCallId: "id-only" },
        { toolCallId: "command", title: "npm run format", kind: "execute", content: [acpEdit] },
        // The call was announced with another file as well, or with something nobody could read.
        { toolCallId: "one-of-two", content: [acpEdit], locations: [{ path: "/w/a.ts" }] },
        { toolCallId: "unread", content: [acpEdit], locations: [{ path: "/w/a.ts" }] },
        { toolCallId: "all-of-one", content: [acpEdit] },
        { toolCallId: "delete", kind: "delete", title: "Clean", locations: [{ path: "/w/a.ts" }] },
        {
          toolCallId: "rename",
          kind: "move",
          rawInput: { oldPath: "/w/a.ts", newPath: "/w/b.ts" },
        },
        // Which of the two is the old name is not said.
        {
          toolCallId: "move",
          kind: "move",
          locations: [{ path: "/w/a.ts" }, { path: "/w/b\n+c.ts" }],
        },
        { toolCallId: "untold", kind: "delete", title: "Delete the old notes" },
        // Names that begin like a line of a change.
        {
          toolCallId: "signs",
          kind: "edit",
          content: [
            { ...acpEdit, path: "+page.svelte" },
            { ...acpEdit, path: "-draft.txt" },
          ],
          locations: [{ path: "+page.svelte" }, { path: "-draft.txt" }],
        },
        { toolCallId: "sign-deleted", kind: "delete", locations: [{ path: "+page.svelte" }] },
        // `write_file` is read for fx alone.
        {
          toolCallId: "private",
          name: "write_file",
          kind: "edit",
          rawInput: { path: "/w/a.ts", content: "x" },
        },
      ];
      const adapter = yield* makeAcpAdapter({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        flavor: {
          driver: ProviderDriverKind.make("acp-test"),
          capabilities: AcpProviderCapabilities,
          makeRuntime: (runtimeInput) =>
            makeFakeAcpRuntime({
              onPrompt: (_prompt, _options, controller) =>
                Effect.gen(function* () {
                  yield* controller.emitSessionUpdate({
                    sessionUpdate: "tool_call",
                    toolCallId: "id-only",
                    title: "Edit a.ts",
                    kind: "edit",
                    status: "pending",
                    content: [acpEdit],
                  });
                  for (const [toolCallId, ...paths] of [
                    ["one-of-two", "/w/a.ts", "/w/b.ts"],
                    ["unread", "/w/a.ts"],
                    ["all-of-one", "/w/a.ts"],
                  ] as const) {
                    yield* controller.emitSessionUpdate({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      title: "Edit",
                      kind: "edit",
                      status: "pending",
                      locations: paths.map((path) => ({ path })),
                    });
                  }
                  yield* controller.emitUndecodableNotification("session/update", {
                    sessionId: controller.sessionId,
                    update: {
                      sessionUpdate: "tool_call_update",
                      toolCallId: "unread",
                      locations: [{ path: 7 }],
                    },
                  });
                  for (const toolCall of requests) {
                    yield* controller.requestPermission({
                      sessionId: controller.sessionId,
                      toolCall,
                      options: ANSWERS,
                    });
                  }
                  return { stopReason: "end_turn" as const };
                }),
            }).pipe(Effect.map((fake) => fake.attach(runtimeInput))),
        },
      });
      const harness = yield* AdapterHarness.open(adapter, {
        modelSelection: { instanceId, model: "default" },
        runtimePolicy: { runtimeMode: "approval-required" },
      });
      const edit = "@@ /w/a.ts @@\n one\n-two\n+2";
      assert.deepEqual(yield* answerEach(harness, requests.length), {
        several: [
          "/w/a.ts\nfile:///w/new.ts",
          "@@ 1/2 /w/a.ts @@\n one\n-two\n+2\n@@ 2/2 write /w/new.ts @@\n+new",
          undefined,
        ],
        "id-only": ["/w/a.ts", edit, "earlier"],
        command: ["npm run format", undefined, undefined],
        "one-of-two": ["/w/a.ts", ...UNSHOWN],
        unread: ["/w/a.ts", ...UNSHOWN],
        "all-of-one": ["/w/a.ts", edit, undefined],
        delete: ["delete /w/a.ts", ...UNSHOWN],
        rename: ["move /w/a.ts -> /w/b.ts", ...UNSHOWN],
        move: ["move /w/a.ts\nmove /w/b⏎+c.ts", ...UNSHOWN],
        untold: ["Delete the old notes", undefined, undefined],
        signs: [
          "./+page.svelte\n./-draft.txt",
          "@@ 1/2 +page.svelte @@\n one\n-two\n+2\n@@ 2/2 -draft.txt @@\n one\n-two\n+2",
          undefined,
        ],
        "sign-deleted": ["delete +page.svelte", undefined, undefined],
        private: ["/w/a.ts", ...UNSHOWN],
      });
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  it("says of every agent's waiting file approval when it shows no change", () => {
    const asked = makeTurnItem(
      ThreadId.make("thread"),
      TurnItemId.make("item"),
      DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
      {
        type: "approval_request",
        status: "waiting",
        completedAt: null,
        requestId: RuntimeRequestId.make("request"),
        requestKind: "file-change",
        prompt: "/w/a.ts",
      },
    );
    const said = (item: OrchestrationV2TurnItem) => {
      const stored = approvalItemForStorage(item);
      return stored.type === "approval_request" ? stored.fileChange : undefined;
    };
    assert.deepEqual(said(asked), { text: "", note: "unshown" });
    // A guest is not told why, and a settled one asks nothing any more.
    assert.notProperty(withoutApprovalFileChange(approvalItemForStorage(asked)), "fileChange");
    assert.isUndefined(said({ ...asked, status: "completed" }));
    assert.isUndefined(said({ ...asked, requestKind: "command" }));
    assert.deepEqual(said({ ...asked, fileChange: { text: "" } }), { text: "" });
  });

  it("shows nothing of an ACP request that may name only a part of the change", () => {
    const shown = (
      content: EffectAcpSchema.ToolCallUpdate["content"],
      ...paths: ReadonlyArray<string>
    ) =>
      acpApprovalFileChange(content, { locations: paths.map((path) => ({ path })) }, "/w")
        .fileChange?.text;
    assert.equal(shown([acpEdit], "/w/a.ts"), "@@ /w/a.ts @@\n one\n-two\n+2");
    assert.isUndefined(shown([acpEdit], "/w/a.ts", "/w/new.ts"));
    assert.isUndefined(shown([{ ...acpEdit, path: "" }], ""));
    // The same file, told in another way, and names that may be another file.
    assert.isDefined(shown([acpEdit], "a.ts", "file:///w/a.ts"));
    for (const path of ["./a.ts", "~/a.ts", "file:///w/a.ts#1", ""]) {
      assert.isUndefined(shown([acpEdit], path), path);
    }
    assert.isUndefined(shown([{ ...acpEdit, path: "/w/a%20b" }], "file:///w/a%20b"));
    const withInput = (path: unknown) =>
      acpApprovalFileChange([acpEdit], { rawInput: { path } }, "/w").fileChange;
    assert.isDefined(withInput("a.ts"));
    assert.isUndefined(withInput("b.ts"));
    assert.isUndefined(withInput(7));
    assert.isUndefined(shown([acpEdit, { type: "terminal", terminalId: "t" }]));
    assert.isUndefined(
      shown([
        {
          type: "diff",
          changes: [{ operation: "modify", path: "/w/a.ts" }],
          patch: { format: "git_patch", text: "@@ -1 +1 @@\n-a\n+b\n" },
        },
      ]),
    );
    assert.isUndefined(shown([{ ...acpEdit, newText: acpEdit.oldText }]));
    // Too large to compare: all old and all new lines would hide what differs.
    const large = "line\n".repeat(30_000);
    assert.deepEqual(
      acpApprovalFileChange([{ ...acpEdit, oldText: large, newText: `${large}end` }], {}, "/w")
        .fileChange,
      { text: "", note: "too-long" },
    );
  });

  it("keeps of a whole file only the lines around its changes", () => {
    const lines = Array.from({ length: 3_000 }, (_, index) => `line ${index}`);
    const newText = lines.with(1_500, "changed").with(2_999, "last").join("\n");
    const { fileChange } = acpApprovalFileChange(
      [{ type: "diff", path: "/w/a.ts", oldText: lines.join("\n"), newText }],
      {},
      null,
    );
    assert.deepEqual(fileChange?.text.split("\n"), [
      "@@ /w/a.ts @@",
      "@@ … @@",
      " line 1497",
      " line 1498",
      " line 1499",
      "-line 1500",
      "+changed",
      " line 1501",
      " line 1502",
      " line 1503",
      "@@ … @@",
      " line 2996",
      " line 2997",
      " line 2998",
      "-line 2999",
      "+last",
    ]);
    assert.isUndefined(fileChange?.cut);

    const shown = (rest: string) =>
      acpApprovalFileChange(
        [{ type: "diff", path: "/w/a.ts", oldText: `a${rest}`, newText: `b${rest}` }],
        {},
        null,
      ).fileChange?.text;
    // Lines left out below the last change are named too; a last line break is no such line.
    assert.equal(shown("\n1\n2\n3\n4\n5"), "@@ /w/a.ts @@\n-a\n+b\n 1\n 2\n 3\n@@ … @@");
    assert.equal(shown("\n1\n2\n3\n"), "@@ /w/a.ts @@\n-a\n+b\n 1\n 2\n 3");
  });

  it("says that a file is written whole when an ACP agent sends no old text", () => {
    const shown = (oldText: string | null | undefined, newText: string) =>
      acpApprovalFileChange(
        [{ type: "diff", path: "/w/a.ts", ...(oldText === undefined ? {} : { oldText }), newText }],
        {},
        null,
      ).fileChange?.text;
    for (const none of [undefined, null, ""]) {
      assert.equal(shown(none, "x"), "@@ write /w/a.ts @@\n+x");
    }
    assert.equal(shown(null, ""), "@@ write /w/a.ts @@");
    assert.isUndefined(shown("", ""));
    assert.equal(shown("x", ""), "@@ /w/a.ts @@\n-x");
  });

  it("cuts right wherever a heading lies", () => {
    const fills = {
      plain: (units: number) => "x".repeat(units),
      pairs: (units: number) => (units % 2 === 1 ? "x" : "") + "😀".repeat(units >> 1),
    };
    const wrong: string[] = [];
    let cases = 0;
    const check = (label: string, files: Parameters<typeof wrongCut>[0]) => {
      const problem = wrongCut(files);
      if (problem !== undefined && wrong.length < 5) wrong.push(`${label}: ${problem}`);
      cases += 1;
    };
    // Found in review: both boundaries lay in the second heading, and `hidden` was -1.
    check("both in one", [
      { path: "/w/a", diff: "x".repeat(27_975) },
      { path: "/w/b", diff: "x".repeat(3_988) },
    ]);

    // The beginning ends at 28,000 characters, the end starts 4,000 before the last one. Each is
    // led over a heading, from 100 characters before it to 100 after it, whatever the other does.
    for (const [name, path, kind, step] of [
      ["short", "/w/b", "plain", 1],
      ["short", "/w/b", "pairs", 3],
      ["pairs in it", "/w/😀😀/b", "plain", 3],
      ["long", `/w/${"long/".repeat(600)}b`, "pairs", 37],
    ] as const) {
      const fill = fills[kind];
      for (const lineBreak of ["", "\n"]) {
        for (const middle of [undefined, 0, 60]) {
          const count = middle === undefined ? 2 : 3;
          const head = (place: number, of: string) =>
            `@@ ${place}/${count} write ${of} @@\n`.length;
          const added = lineBreak === "" ? 2 : 4;
          const files = (first: number, last: number) => [
            { path: "/w/a", diff: fill(first) + lineBreak },
            ...(middle === undefined ? [] : [{ path: "/w/m", diff: "m".repeat(middle) }]),
            { path, diff: fill(last) + lineBreak },
          ];
          const between =
            middle === undefined ? 0 : head(2, "/w/m") + (middle === 0 ? 0 : middle + 2);
          const heading = head(count, path);
          const [firsts, lasts] = [28_000 - head(1, "/w/a") - added, 4_000 - heading - added + 1];
          for (let by = -100; by <= heading + between + 100; by += step) {
            for (const last of [10, lasts + 1, lasts + 40, 9_000]) {
              check(`${name} ${kind} ${count} first ${by} ${last}`, files(firsts - by, last));
            }
            for (const first of [firsts - 30, firsts + 1, 30_000]) {
              check(`${name} ${kind} ${count} last ${by} ${first}`, files(first, lasts + by));
            }
          }
        }
      }
    }
    // The other limits, 1,000 lines and 100 lines, end at whole lines.
    for (let first = 990; first <= 1_005; first += 1) {
      for (let last = 90; last <= 105; last += 1) {
        const [a, b] = [first, last].map((count) => "x\n".repeat(count));
        check(`lines ${first} ${last}`, [
          { path: "/w/a", diff: a! },
          { path: "/w/b", diff: b! },
        ]);
      }
    }
    assert.deepEqual(wrong, []);
    assert.isAbove(cases, 20_000);
  });

  it("leaves a change out rather than losing the approval", () => {
    assert.deepEqual(
      approvalFileChange(() => {
        throw new Error("no lines");
      }),
      {},
    );
    // What the schema of the request rules out, should it come all the same.
    assert.deepEqual(codexApprovalFileChange([{ ...codexDelete, diff: undefined as never }]), {});
    // A heading is never cut, so one without a limit would lift the limit of the whole.
    assert.deepEqual(
      codexApprovalFileChange([codexDelete, { ...codexDelete, path: "x".repeat(10_000) }]),
      { fileChange: { text: "", note: "too-long" } },
    );
  });

  it("begins the end after a cut with the file or edit it belongs to", () => {
    const file = (word: string, count = 1_200) =>
      Array.from({ length: count }, (_, index) => `${word} ${index}`).join("\n");
    const rows = (word: string) => file(word).replace(/^/gmu, "+");
    const add = (path: string, diff: string): CodexSchema.V2FileUpdateChange => ({
      path,
      kind: { type: "add" },
      diff,
    });
    const codex = codexApprovalFileChange([add("/w/1", file("a")), add("/w/2", file("b"))]);
    const heading = "@@ 2/2 write /w/2 @@";
    const { text, cut } = codex.fileChange!;
    const end = cut!.end.split("\n");
    assert.deepEqual(end.slice(0, 3), [heading, "@@ … @@", "+b 1100"]);
    assert.equal(end.length, 102);
    // What is said once more above the end does not count as shown.
    const whole = `@@ 1/2 write /w/1 @@\n${rows("a")}\n${heading}\n${rows("b")}`;
    const shownEnd = cut!.end.replace(`${heading}\n@@ … @@\n`, "");
    assert.equal(text.length + cut!.hidden + shownEnd.length, whole.length);

    // Claude's several edits of one file read the same way.
    const edit = (word: string) => ({ old_string: "", new_string: file(word) });
    const claude = change("multiedit", { edits: [edit("a"), edit("b")] })!;
    assert.isTrue(claude.cut!.end.startsWith("@@ 2/2 @@\n@@ … @@\n+b 1100\n"));

    // An end that begins with a heading, or within one, needs no second one.
    const next = codexApprovalFileChange([add("/w/1", file("a")), add("/w/2", file("b", 99))]);
    assert.isTrue(next.fileChange!.cut!.end.startsWith(`${heading}\n+b 0\n`));
    const within = codexApprovalFileChange([
      add("/w/1", file("a")),
      add("/w/2", "x".repeat(3_990)),
    ]);
    assert.isTrue(within.fileChange!.cut!.end.startsWith(`${heading}\n+xxx`));

    // Neither a hunk nor a line of a file passes for such a heading.
    const hunks = `@@ -1 +1,1200 @@\n-a\n${rows("c")}\u2028@@ 9/9 write /w/other @@\n${rows("d")}`;
    const update = codexApprovalFileChange([codexDelete, { ...codexUpdate, diff: hunks }]);
    assert.isTrue(update.fileChange!.cut!.end.startsWith("+d 1100\n"));
    assert.isUndefined(update.fileChange!.cut!.writes);

    // A file written whole between two long edits: its heading is left out, and the cut says so.
    const between = codexApprovalFileChange([
      { ...codexUpdate, diff: `@@ -1 +1,1200 @@\n-a\n${rows("c")}` },
      add("/w/2", "b"),
      { ...codexUpdate, diff: `@@ -1 +1,1200 @@\n-a\n${rows("d")}` },
    ]);
    assert.isTrue(between.fileChange!.cut!.writes);
  });

  it.effect("keeps the end of a long name in sight on Claude's card", () =>
    Effect.gen(function* () {
      const { harness, claude } = yield* makeSupervisedThread;
      const file_path = `/workspace/${"deep/".repeat(100)}.ssh/config`;
      yield* claude
        .requestToolPermission({
          toolName: "Write",
          toolInput: { file_path, content: "x" },
          toolUseID: "tool-write",
        })
        .pipe(Effect.forkScoped);
      yield* harness.awaitRequest();
      const { turnItem } = yield* harness.awaitEventOf(
        "turn_item.updated",
        (event) => event.turnItem.type === "approval_request",
      );
      const prompt = turnItem.type === "approval_request" ? turnItem.prompt : undefined;
      assert.match(prompt ?? "", /^Write: \/workspace\/deep.* … .*\/deep\/\.ssh\/config$/u);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  it.effect("carries what Claude would write while it waits", () =>
    Effect.gen(function* () {
      const { harness, claude } = yield* makeSupervisedThread;
      const asked = yield* claude
        .requestToolPermission({
          toolName: "Edit",
          toolInput: {
            file_path: "/workspace/notes.md",
            old_string: "# Notes\nold line",
            new_string: "# Notes\nnew line",
          },
          toolUseID: "tool-edit",
        })
        .pipe(Effect.forkScoped);
      const request = yield* harness.awaitRequest();
      const { turnItem } = yield* harness.awaitEventOf(
        "turn_item.updated",
        (event) =>
          event.turnItem.type === "approval_request" && event.turnItem.requestId === request.id,
      );

      // As a client reads it: what the contract does not know is dropped.
      const waiting = decodeItem(projectTurnItemForWire(turnItem));
      assert.deepEqual(waiting.type === "approval_request" ? waiting.fileChange : undefined, {
        text: " # Notes\n-old line\n+new line",
        outside: ["/workspace/notes.md"],
      });

      assert.notProperty(withoutApprovalFileChange(turnItem), "fileChange");

      yield* harness.session.respondToRuntimeRequest({
        requestId: request.id,
        decision: "decline",
      });
      assert.equal((yield* Fiber.join(asked))?.behavior, "deny");
    }).pipe(Effect.provide(AdapterHarness.testLayer())),
  );

  it.effect("is stored without the change once it is settled, however it was", () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("approval-change");
      const thread = makeThread(threadId, now, {
        projectId: ProjectId.make("project"),
        title: "Approvals",
        modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "opus" },
        snoozedUntil: null,
        snoozedAt: null,
      });
      yield* sink.write({ events: [threadCreatedEvent("created", thread)] });
      const { fileChange } = claudeApprovalFileChange("write", { content: "a" });
      for (const [index, status] of (
        ["completed", "failed", "cancelled", "interrupted"] as const
      ).entries()) {
        const itemId = TurnItemId.make(`approval-${status}`);
        const item = makeTurnItem(threadId, itemId, now, {
          type: "approval_request",
          ordinal: index + 1,
          status: "waiting",
          completedAt: null,
          requestId: RuntimeRequestId.make(`request-${status}`),
          requestKind: "file-change",
          prompt: "notes.md",
          ...(fileChange === undefined ? {} : { fileChange }),
        });
        yield* sink.write({ events: [turnItemUpdatedEvent(`asked-${status}`, item)] });
        assert.property(yield* projections.getTurnItem({ threadId, itemId }), "fileChange");

        const settled = turnItemUpdatedEvent(`settled-${status}`, { ...item, status });
        // An answer is a command; every other way out is a plain write.
        const { storedEvents } =
          status === "completed"
            ? yield* sink.commitCommand({
                commandId: CommandId.make("answer"),
                commandType: "runtime-request.respond",
                threadId,
                acceptedAt: now,
                effects: [],
                events: [settled],
              })
            : { storedEvents: yield* sink.write({ events: [settled] }) };
        assert.equal(storedEvents.length, 1);
        assert.notProperty(storedEvents[0]!.event.payload, "fileChange");
        const stored = yield* projections.getTurnItem({ threadId, itemId });
        assert.equal(stored?.status, status);
        assert.notProperty(stored, "fileChange");
      }
    }).pipe(Effect.provide(makePersistenceLayers().layerAll)),
  );

  it("names what the lines alone do not say", () => {
    assert.equal(change("write", { content: "one\ntwo" })?.text, "@@ write @@\n+one\n+two");
    assert.equal(
      change("edit", { old_string: "a", new_string: "", replace_all: true })?.text,
      "@@ replace_all @@\n-a",
    );
    assert.equal(
      change("multiedit", {
        edits: [
          { old_string: "a", new_string: "b" },
          { old_string: "c", new_string: "d", replace_all: true },
        ],
      })?.text,
      "@@ 1/2 @@\n-a\n+b\n@@ 2/2 replace_all @@\n-c\n+d",
    );
    assert.equal(
      change("notebookedit", { cell_id: "c4\n+x", new_source: "", edit_mode: "delete" })?.text,
      "@@ c4 +x delete @@",
    );
    assert.equal(
      change("notebookedit", { cell_id: "c4", new_source: "run()", cell_type: "code" })?.text,
      "@@ c4 replace cell_type=code @@\n+run()",
    );
  });

  it("reads the fields of the tool that asks, not others beside them", () => {
    const others = { content: "x", new_source: "x", edits: [{ old_string: "x", new_string: "x" }] };
    assert.equal(change("edit", { ...others, old_string: "a", new_string: "b" })?.text, "-a\n+b");
    assert.equal(change("write", { ...others, content: "a" })?.text, "@@ write @@\n+a");
  });

  it("says nothing about an input it cannot read whole, or about another tool", () => {
    assert.isUndefined(
      change("multiedit", { edits: [{ old_string: "a", new_string: "b" }, { old_string: 1 }] }),
    );
    assert.isUndefined(change("bash", { content: "a" }));
  });

  it("shares one allowance for the comparison between all edits", () => {
    const lines = (word: string) =>
      Array.from({ length: 600 }, (_, i) => `${word} ${i}`).join("\n");
    const small = { old_string: "same\na", new_string: "same\nb" };
    const large = { old_string: lines("old"), new_string: lines("new") };
    assert.isTrue(
      change("multiedit", { edits: [small, small] })!.text.endsWith("@@ 2/2 @@\n same\n-a\n+b"),
    );
    // The large edit runs into the limit, so nothing after it is compared.
    const { text, cut } = change("multiedit", { edits: [large, small] })!;
    assert.isTrue((cut?.end ?? text).endsWith("@@ 2/2 @@\n-same\n-a\n+same\n+b"));
  });

  it("cuts a change of several megabytes and counts what is left out", () => {
    const content = Array.from({ length: 200_000 }, (_, index) => `line number ${index}`).join(
      "\n",
    );
    const cut = change("write", { content })!;
    const whole = `@@ write @@\n${content.replace(/^/gmu, "+")}`;
    const end = cut.cut!.end.replace(/^\+…/u, "");
    assert.isAtMost(cut.text.length + end.length, 32_000);
    assert.isTrue(whole.startsWith(cut.text));
    assert.isTrue(whole.endsWith(end));
    assert.equal(cut.text.length + cut.cut!.hidden + end.length, whole.length);
  });

  it("says which kind of line an end without a line break goes on with", () => {
    const old_string = `a${"- b ".repeat(20_000)}`;
    assert.match(change("edit", { old_string, new_string: "" })!.cut!.end, /^-…[- b]{4000}$/u);
    assert.match(change("write", { content: old_string })!.cut!.end, /^\+…[- b]{4000}$/u);
  });

  it("cuts by lines too, since a card draws each of them", () => {
    const cut = change("write", { content: "\n".repeat(9_999) })!;
    assert.equal(cut.text.split("\n").length, 1_000);
    assert.equal(cut.cut!.end.split("\n").length, 100);
  });
});
