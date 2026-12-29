import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ClaudeAdapter from "./Adapters/ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./Adapters/ClaudeQueryFake.ts";
import { claudeApprovalFileChange, withoutApprovalFileChange } from "./approvalFileChange.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { projectTurnItemForWire } from "./WireProjection.ts";
import {
  makeThread,
  makeTurnItem,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";

const change = (tool: string, toolInput: Record<string, unknown>) =>
  claudeApprovalFileChange(tool, toolInput).fileChange;

const DEFAULT_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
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

describe("a file change approval", () => {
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
