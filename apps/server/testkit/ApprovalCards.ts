import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import { AcpProviderCapabilities, makeAcpAdapter } from "@t3tools/provider-acp/server/adapter";
import { makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../src/config.ts";
import { makeFakeCodexClient } from "../src/orchestration-v2/Adapters/CodexFakeClient.ts";
import * as CodexAdapter from "../src/orchestration-v2/Adapters/CodexAdapter.ts";
import { CODEX_DEFAULT_INSTANCE_ID } from "../src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { projectTurnItemForWire } from "../src/orchestration-v2/WireProjection.ts";
import * as CodexSampleUsage from "../src/usage/CodexSampleUsage.ts";
import { makeReplayServerConfig } from "./ProviderReplayHarness.ts";

const ACP_INSTANCE = ProviderInstanceId.make("acp-approval-cards");
const ACP_ANSWERS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
] as const;
const CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

type Policy = Partial<ProviderAdapterRuntimePolicy>;

export interface ApprovalCard {
  readonly prompt: string | undefined;
  readonly fileChange: ProviderApprovalFileChange | undefined;
}

/** A folder with a project in it, and what lies beside the project. Real paths, as macOS has links. */
export const makeProjectFolder = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-approval-cards-" }),
  );
  const project = path.join(home, "work", "project");
  yield* fileSystem.makeDirectory(project, { recursive: true });
  return { home, project };
});

/** Answers each card by `answer` until the turn ends, and gives the cards by the agent's own ids. */
const answerCards = Effect.fnUntraced(function* (
  harness: AdapterHarness.AdapterHarness,
  answer: (nativeId: string) => ProviderApprovalDecision,
) {
  const turn = yield* (yield* harness.ensureThread()).startTurn("Change the files.");
  const seen = new Set<RuntimeRequestId>();
  yield* Effect.gen(function* () {
    while (true) {
      const { id, nativeRequestRef } = yield* turn.awaitRequest((request) => !seen.has(request.id));
      seen.add(id);
      yield* turn.respond({ requestId: id, decision: answer(nativeRequestRef?.nativeId ?? "") });
    }
  }).pipe(Effect.forkScoped);
  yield* turn.awaitTerminal();
  const cards: Record<string, ApprovalCard> = {};
  for (const item of harness.turnItems()) {
    // As a client reads it: what the contract does not know is dropped.
    const shown = decodeItem(projectTurnItemForWire(item));
    if (shown.type !== "approval_request") continue;
    cards[shown.nativeItemRef?.nativeId ?? ""] = {
      prompt: shown.prompt,
      fileChange: shown.fileChange,
    };
  }
  return cards;
});

/** The cards of these requests of an ACP agent, one after the other, all declined. */
export const acpCards = Effect.fnUntraced(function* (
  policy: Policy,
  requests: ReadonlyArray<EffectAcpSchema.ToolCallUpdate>,
  /** What it sends first. One that is no update of a call is sent as one that nobody can read. */
  before: ReadonlyArray<EffectAcpSchema.SessionUpdate | { readonly unread: string }> = [],
) {
  const adapter = yield* makeAcpAdapter({
    instanceId: ACP_INSTANCE,
    selfInvocation: yield* resolveSelfInvocation(),
    flavor: {
      driver: ProviderDriverKind.make("acp-test"),
      capabilities: AcpProviderCapabilities,
      makeRuntime: (runtimeInput) =>
        makeFakeAcpRuntime({
          onPrompt: (_prompt, _options, controller) =>
            Effect.gen(function* () {
              for (const update of before) {
                yield* "unread" in update
                  ? controller.emitUndecodableNotification("session/update", {
                      sessionId: controller.sessionId,
                      update: {
                        sessionUpdate: "tool_call_update",
                        toolCallId: update.unread,
                        locations: [{ path: 7 }],
                      },
                    })
                  : controller.emitSessionUpdate(update);
              }
              for (const toolCall of requests) {
                yield* controller.requestPermission({
                  sessionId: controller.sessionId,
                  toolCall,
                  options: ACP_ANSWERS,
                });
              }
              return { stopReason: "end_turn" as const };
            }),
        }).pipe(Effect.map((fake) => fake.attach(runtimeInput))),
    },
  });
  const harness = yield* AdapterHarness.open(adapter, {
    modelSelection: { instanceId: ACP_INSTANCE, model: "default" },
    runtimePolicy: { runtimeMode: "approval-required", ...policy },
  });
  return yield* answerCards(harness, () => "decline");
});

export interface CodexAsk {
  readonly id: string;
  /** Not announced at all when left out. */
  readonly changes?: ReadonlyArray<CodexSchema.V2FileUpdateChange>;
  /** What Codex makes of them before it asks. */
  readonly updated?: ReadonlyArray<CodexSchema.V2FileUpdateChange> | undefined;
  readonly grantRoot?: string;
  /** Asks in the form that Codex had before. */
  readonly former?: boolean;
  /** Asks to write to this folder instead. */
  readonly write?: string;
  readonly decision?: ProviderApprovalDecision;
}

/** The cards of these file changes of Codex, one after the other, and what Codex was answered. */
export const codexCards = Effect.fnUntraced(function* (
  policy: Policy,
  asks: ReadonlyArray<CodexAsk>,
) {
  const answers: Record<string, unknown> = {};
  const fake = yield* makeFakeCodexClient({
    onTurnStart: ({ threadId, turnId, controller }) =>
      Effect.gen(function* () {
        for (const { id, changes, updated, grantRoot, former, write } of asks) {
          if (write !== undefined) {
            yield* controller.sendServerRequest("item/permissions/requestApproval", {
              threadId,
              turnId,
              itemId: id,
              cwd: "/",
              startedAtMs: 1790297014297,
              permissions: { fileSystem: { write: [write] } },
            });
            continue;
          }
          if (former) {
            const answer = yield* controller.sendServerRequest("applyPatchApproval", {
              callId: id,
              conversationId: threadId,
              fileChanges: Object.fromEntries(
                (changes ?? []).map(({ path, diff, kind }) => [
                  path,
                  kind.type === "update"
                    ? { ...kind, unified_diff: diff }
                    : { type: kind.type, content: diff },
                ]),
              ),
              grantRoot: grantRoot ?? null,
            });
            answers[id] = (answer as CodexSchema.ApplyPatchApprovalResponse).decision;
            continue;
          }
          if (changes !== undefined) {
            yield* controller.emitItem({
              phase: "started",
              threadId,
              turnId,
              item: { type: "fileChange", id, status: "inProgress", changes },
            });
          }
          if (updated !== undefined) {
            yield* controller.emitNotification("item/fileChange/patchUpdated", {
              threadId,
              turnId,
              itemId: id,
              changes: updated,
            });
          }
          const answer = yield* controller.sendServerRequest("item/fileChange/requestApproval", {
            threadId,
            turnId,
            itemId: id,
            startedAtMs: 1790297014297,
            reason: null,
            grantRoot: grantRoot ?? null,
          });
          answers[id] = (answer as CodexSchema.FileChangeRequestApprovalResponse).decision;
        }
        yield* controller.completeTurn({ threadId, turnId });
      }),
  });
  const serverConfig = yield* makeReplayServerConfig("approval-cards").pipe(Effect.orDie);
  const adapter = yield* CodexAdapter.makeCodexAdapter({
    instanceId: CODEX_DEFAULT_INSTANCE_ID,
    settings: CODEX_SETTINGS,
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
    runtimePolicy: { runtimeMode: "approval-required", ...policy },
  });
  const decisions = new Map(asks.map(({ id, decision }) => [id, decision ?? "decline"]));
  const cards = yield* answerCards(harness, (id) => decisions.get(id) ?? "decline");
  return { cards, answers };
});
