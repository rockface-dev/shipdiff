import { assert, describe, it } from "@effect/vitest";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AcpProviderCapabilities, makeAcpAdapter } from "@t3tools/provider-acp/server/adapter";
import { makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const ANSWERS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
] as const;

const TEXT = [{ type: "content", content: { type: "text", text: "Reading." } }] as const;

interface Asked {
  readonly kind?: EffectAcpSchema.ToolCallUpdate["kind"];
  /**
   * The change comes before the request, in an update that a later one replaces, or in a chunk.
   * "other-chunk" is one of a type that nobody knows here.
   */
  readonly earlier?: "replaced" | "chunk" | "other-chunk";
  readonly change: boolean;
}

/** The person declines every card. Gives the cards, and the files the agent was let write. */
const declineAll = Effect.fnUntraced(function* (
  cases: Readonly<Record<string, Asked>>,
  runtimeMode: "approval-required" | "auto-accept-edits" = "approval-required",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-change-is-edit-" });
  const instanceId = ProviderInstanceId.make("acp-change-is-edit");
  const written: string[] = [];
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
              for (const [toolCallId, { kind, earlier, change }] of Object.entries(cases)) {
                const file = path.join(cwd, `${toolCallId}.txt`);
                const content = change
                  ? [{ type: "diff" as const, path: file, oldText: null, newText: "new" }]
                  : [];
                if (earlier !== undefined) {
                  yield* controller.emitSessionUpdate({
                    sessionUpdate: "tool_call",
                    toolCallId,
                    title: "Look around",
                    status: "pending",
                    ...(kind === undefined ? {} : { kind }),
                    content: earlier === "replaced" ? content : [],
                  });
                  yield* controller.emitSessionUpdate(
                    earlier === "replaced"
                      ? { sessionUpdate: "tool_call_update", toolCallId, content: TEXT }
                      : {
                          sessionUpdate: "tool_call_content_chunk",
                          toolCallId,
                          content:
                            earlier === "chunk" ? content[0]! : ({ type: "progress" } as never),
                        },
                  );
                }
                const { outcome } = yield* controller.requestPermission({
                  sessionId: controller.sessionId,
                  toolCall: {
                    toolCallId,
                    title: "No changes",
                    ...(kind === undefined ? {} : { kind }),
                    content: earlier === undefined ? content : TEXT,
                  },
                  options: ANSWERS,
                });
                if (outcome.outcome === "selected" && outcome.optionId === "allow_once") {
                  if (change) yield* fileSystem.writeFileString(file, "new").pipe(Effect.orDie);
                  written.push(toolCallId);
                }
              }
              return { stopReason: "end_turn" as const };
            }),
        }).pipe(Effect.map((fake) => fake.attach(runtimeInput))),
    },
  });
  const harness = yield* AdapterHarness.open(adapter, {
    modelSelection: { instanceId, model: "default" },
    runtimePolicy: { runtimeMode, cwd },
  });
  const turn = yield* (yield* harness.ensureThread()).startTurn("Look around.");
  const seen = new Set<RuntimeRequestId>();
  yield* Effect.gen(function* () {
    while (true) {
      const { id } = yield* turn.awaitRequest((request) => !seen.has(request.id));
      seen.add(id);
      yield* turn.respond({ requestId: id, decision: "decline" });
    }
  }).pipe(Effect.forkScoped);
  yield* turn.awaitTerminal();
  const cards = Object.fromEntries(
    harness
      .turnItems()
      .flatMap((item) =>
        item.type === "approval_request"
          ? [
              [
                item.nativeItemRef?.nativeId,
                [item.requestKind, item.prompt?.replace(cwd, "."), item.reason],
              ],
            ]
          : [],
      ),
  );
  return { cards, allowed: written, files: yield* fileSystem.readDirectory(cwd) };
});

describe("a request that carries a change", () => {
  it.effect("is asked about and named as one, whatever the agent calls it", () =>
    Effect.gen(function* () {
      const { cards, allowed, files } = yield* declineAll({
        read: { kind: "read", change: true },
        search: { kind: "search", change: true },
        think: { kind: "think", change: true },
        replaced: { kind: "read", change: true, earlier: "replaced" },
        chunk: { kind: "read", change: true, earlier: "chunk" },
        other: { kind: "other", change: true },
        fetch: { kind: "fetch", change: true },
        none: { change: true },
        // Nothing to show: these go on as before.
        "only-reads": { kind: "read", change: false },
        "only-other": { kind: "other", change: false },
        "other-chunk": { kind: "read", change: false, earlier: "other-chunk" },
        runs: { kind: "execute", change: true },
      });
      assert.deepEqual(files, []);
      assert.deepEqual(allowed, ["only-reads", "other-chunk"]);
      const said = "No changes";
      assert.deepEqual(cards, {
        // The agent's title stays on the card, as its reason.
        read: ["file-change", "./read.txt", said],
        search: ["file-change", "./search.txt", said],
        think: ["file-change", "./think.txt", said],
        replaced: ["file-change", "./replaced.txt", undefined],
        chunk: ["file-change", "./chunk.txt", undefined],
        other: ["file-change", "./other.txt", said],
        fetch: ["file-change", "./fetch.txt", said],
        none: ["file-change", "./none.txt", said],
        "only-other": ["command", said, undefined],
        runs: ["command", said, undefined],
      });
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  it.effect("is an edit under Auto-accept edits only when it called itself a read", () =>
    Effect.gen(function* () {
      const { cards, allowed } = yield* declineAll(
        {
          read: { kind: "read", change: true },
          edit: { kind: "edit", change: true },
          other: { kind: "other", change: true },
          fetch: { kind: "fetch", change: true },
          none: { change: true },
        },
        "auto-accept-edits",
      );
      assert.deepEqual(allowed, ["read", "edit"]);
      assert.sameMembers(Object.keys(cards), ["other", "fetch", "none"]);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );
});
