import { assert, describe, it } from "@effect/vitest";
import { acpRequestFileChange } from "@t3tools/provider-acp/server/approvalFileChange";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import {
  acpCards,
  type ApprovalCard,
  codexCards,
  makeProjectFolder,
} from "../../testkit/ApprovalCards.ts";
import * as ServerSettings from "../serverSettings.ts";

const TestLayer = Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest());

const makeProject = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const { project } = yield* makeProjectFolder;
  yield* fileSystem.writeFileString(`${project}/old.txt`, "old\n");
  yield* fileSystem.writeFileString(`${project}/taken.txt`, "a person's text\n");
  // The third line came in after the agent had read the file.
  yield* fileSystem.writeFileString(`${project}/build.sh`, "step 1\nstep 2\nmine\nstep 3\n");
  return project;
});

const saidOf = (cards: Readonly<Record<string, ApprovalCard>>) =>
  Object.fromEntries(
    Object.entries(cards).map(([id, { fileChange }]) => [
      id,
      [fileChange?.replaces, fileChange?.disk],
    ]),
  );

const OUTDATED = {
  type: "diff",
  path: "build.sh",
  oldText: "step 1\nstep 2\nstep 3\n",
  newText: "step 1\nstep two\nstep 3\n",
} as const;

describe("a card for a change that takes text away unseen", () => {
  it.effect("says so for an ACP agent", () =>
    Effect.gen(function* () {
      const cwd = yield* makeProject;
      const path = (name: string) => ({ path: `${cwd}/${name}` });
      const cards = yield* acpCards({ cwd }, [
        { toolCallId: "outdated", kind: "edit", content: [OUTDATED] },
        {
          toolCallId: "passage",
          kind: "edit",
          content: [{ ...OUTDATED, oldText: "step 2", newText: "step two" }],
        },
        {
          toolCallId: "over",
          kind: "move",
          rawInput: { oldPath: "old.txt", newPath: "taken.txt" },
        },
        { toolCallId: "two", kind: "move", locations: [path("old.txt"), path("taken.txt")] },
        // The new name is not there yet, so its text cannot be looked for under it.
        {
          toolCallId: "moved-edit",
          kind: "move",
          rawInput: { oldPath: path("old.txt").path, newPath: path("new.txt").path },
          content: [{ type: "diff", ...path("new.txt"), oldText: "old", newText: "new" }],
        },
        { toolCallId: "free", kind: "move", locations: [path("old.txt"), path("new.txt")] },
      ]);
      assert.deepEqual(saidOf(cards), {
        outdated: [undefined, "differs"],
        passage: [undefined, undefined],
        over: [true, undefined],
        two: [true, undefined],
        "moved-edit": [undefined, "unread"],
        free: [undefined, undefined],
      });
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("says so at Kiro's review, of the change it sent before", () =>
    Effect.gen(function* () {
      const cwd = yield* makeProject;
      const said = (content: ReadonlyArray<unknown>, unread = false) =>
        acpRequestFileChange({
          driver: "kiro",
          request: {
            sessionId: "session",
            toolCall: { toolCallId: "review", title: "Review changes" },
            options: [],
            _meta: {
              kiro: {
                type: "turn_approval",
                files: [{ path: `${cwd}/build.sh`, toolCallId: "write" }],
              },
            },
          },
          named: { toolCallId: "review" },
          tools: new Map([["write", { toolCallId: "write", data: { content } }]]),
          unread: () => unread,
          cwd,
        }).fileChange?.disk;
      const sent = { ...OUTDATED, path: `file://${cwd}/build.sh` };
      assert.equal(said([sent]), "differs");
      assert.isUndefined(said([{ ...sent, oldText: "step 2" }]));
      // This server keeps only the end of a long text.
      assert.equal(said([{ ...sent, oldText: "[Earlier output truncated]\n\nstep 3" }]), "unread");
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("says so when Codex gives a file the name of another one", () =>
    Effect.gen(function* () {
      const cwd = yield* makeProject;
      const move = (id: string, to: string) => ({
        id,
        changes: [
          {
            path: `${cwd}/old.txt`,
            kind: { type: "update" as const, move_path: `${cwd}/${to}` },
            diff: "",
          },
        ],
      });
      const { cards } = yield* codexCards({ cwd }, [
        move("over", "taken.txt"),
        move("free", "new"),
      ]);
      assert.deepEqual(saidOf(cards), { over: [true, undefined], free: [undefined, undefined] });
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
