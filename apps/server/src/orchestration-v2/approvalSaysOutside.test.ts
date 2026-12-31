import { assert, describe, it } from "@effect/vitest";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  acpCards,
  type ApprovalCard,
  codexCards,
  makeProjectFolder,
} from "../../testkit/ApprovalCards.ts";
import * as ServerSettings from "../serverSettings.ts";
import { claudeApprovalFileChange, codexAccessFileChange } from "./approvalFileChange.ts";

const TestLayer = Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest());

/** A project whose `notes.txt` is a link to `keys/config` beside the project's folder. */
const makeLinkedProject = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { home, project } = yield* makeProjectFolder;
  const config = path.join(home, "keys", "config");
  yield* fileSystem.makeDirectory(path.dirname(config));
  yield* fileSystem.writeFileString(config, "Host a\n");
  yield* fileSystem.symlink(config, path.join(project, "notes.txt"));
  yield* fileSystem.writeFileString(path.join(project, "a.txt"), "a\n");
  return { home, project, config };
});

const outsideOf = (cards: Readonly<Record<string, ApprovalCard>>) =>
  Object.fromEntries(Object.entries(cards).map(([id, card]) => [id, card.fileChange?.outside]));

describe("a card for a file outside the thread's folder", () => {
  it.effect("names its real place for an ACP agent, with and without the change", () =>
    Effect.gen(function* () {
      const { project, config } = yield* makeLinkedProject;
      const diff = (path: string) =>
        ({ type: "diff", path, oldText: "a\n", newText: "b\n" }) as const;
      const cards = yield* acpCards({ cwd: project }, [
        { toolCallId: "link", kind: "edit", content: [diff(`${project}/notes.txt`)] },
        { toolCallId: "no-change", kind: "edit", locations: [{ path: "notes.txt" }] },
        { toolCallId: "input", kind: "edit", rawInput: { file_path: "../../keys/config" } },
        { toolCallId: "moved", kind: "move", rawInput: { oldPath: "a.txt", newPath: "notes.txt" } },
        { toolCallId: "deleted", kind: "delete", locations: [{ path: "notes.txt" }] },
        // Neither word of the agent makes a write one that touches only the link.
        {
          toolCallId: "says-delete",
          kind: "delete",
          locations: [{ path: "notes.txt" }],
          content: [diff("notes.txt")],
        },
        { toolCallId: "says-old", kind: "edit", rawInput: { oldPath: "notes.txt" } },
        { toolCallId: "inside", kind: "edit", content: [diff("a.txt")] },
        {
          toolCallId: "many",
          kind: "edit",
          locations: ["1", "2", "a.txt", "3", "4", "5"].map((name) => ({ path: `../${name}` })),
        },
      ]);
      const beside = (name: string) => project.replace(/project$/u, name);
      assert.deepEqual(outsideOf(cards), {
        link: [config],
        "no-change": [config],
        input: [config],
        moved: [config],
        // Only the link goes.
        deleted: undefined,
        "says-delete": [config],
        "says-old": [config],
        inside: undefined,
        many: [beside("1"), beside("2"), beside("a.txt"), "… +3"],
      });
      assert.equal(cards["no-change"]?.fileChange?.note, "unshown");
      assert.include(cards.link?.fileChange?.text, "\n-a\n+b");
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("knows the thread's other folders", () =>
    Effect.gen(function* () {
      const { home, project, config } = yield* makeLinkedProject;
      const cards = yield* acpCards(
        { cwd: project, workspace: { folders: [], extraRoots: [`${home}/keys`] } },
        [
          { toolCallId: "added", kind: "edit", locations: [{ path: config }] },
          { toolCallId: "beside", kind: "edit", locations: [{ path: `${home}/b.txt` }] },
        ],
      );
      assert.deepEqual(outsideOf(cards), { added: undefined, beside: [`${home}/b.txt`] });
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("names it also when an update of the call named one that cannot be checked", () =>
    Effect.gen(function* () {
      const { project, config } = yield* makeLinkedProject;
      const call = (toolCallId: string, ...paths: ReadonlyArray<string>) =>
        ({
          sessionUpdate: "tool_call",
          toolCallId,
          title: "Edit",
          kind: "edit",
          locations: paths.map((path) => ({ path })),
        }) as const;
      const path = "~/.t3-none/config";
      const cards = yield* acpCards(
        { cwd: project },
        [
          { toolCallId: "home" },
          { toolCallId: "replaced" },
          { toolCallId: "own", locations: [{ path: config }] },
          { toolCallId: "dropped", kind: "edit", locations: [{ path: config }] },
          { toolCallId: "chunk" },
        ],
        [
          call("home", path),
          call("replaced", path),
          { ...call("replaced", "a.txt"), sessionUpdate: "tool_call_update" },
          call("own", path),
          { unread: "dropped" },
          call("chunk", "a.txt"),
          {
            sessionUpdate: "tool_call_content_chunk",
            toolCallId: "chunk",
            content: { type: "diff", path, newText: "a" },
          },
        ],
      );
      const home = cards.home?.fileChange?.outside?.[0] ?? "";
      assert.match(home, /^\/.*\/\.t3-none\/config$/u);
      assert.deepEqual(outsideOf(cards), {
        home: [home],
        replaced: [home],
        own: [config, home],
        dropped: [config],
        chunk: [home],
      });
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("keeps the end of a folder in sight that Codex asks to write to", () =>
    Effect.gen(function* () {
      const { project } = yield* makeLinkedProject;
      const { cards } = yield* codexCards({ cwd: project }, [
        { id: "folder", write: `/w/${"deep/".repeat(60)}.ssh` },
      ]);
      assert.match(cards.folder?.prompt ?? "", /^write \/w\/deep.* … .*\/deep\/\.ssh$/u);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("names it for Codex, also of a new name and of a folder it asks for", () =>
    Effect.gen(function* () {
      const { home, project, config } = yield* makeLinkedProject;
      const diff = "@@ -1 +1 @@\n-a\n+b\n";
      const { cards } = yield* codexCards({ cwd: project }, [
        {
          id: "link",
          changes: [
            { path: `${project}/notes.txt`, kind: { type: "update", move_path: null }, diff },
          ],
        },
        {
          id: "moved",
          changes: [
            {
              path: `${project}/a.txt`,
              kind: { type: "update", move_path: `${project}/../../keys/new` },
              diff,
            },
          ],
        },
        {
          id: "folder",
          changes: [{ path: `${project}/b.txt`, kind: { type: "add" }, diff: "b" }],
          grantRoot: `${home}/keys`,
        },
        {
          id: "inside",
          changes: [{ path: `${project}/a.txt`, kind: { type: "delete" }, diff: "a" }],
        },
      ]);
      assert.deepEqual(outsideOf(cards), {
        link: [config],
        moved: [`${home}/keys/new`],
        folder: [`${home}/keys`],
        inside: undefined,
      });
      assert.deepEqual(
        codexAccessFileChange(
          {
            fileSystem: {
              read: ["/usr/share"],
              write: [`${project}/build`],
              entries: [
                { access: "write", path: { type: "path", path: `${project}/notes.txt` } },
                { access: "write", path: { type: "glob_pattern", pattern: `${home}/keys/*.pem` } },
                { access: "write", path: { type: "glob_pattern", pattern: "**/*.ts" } },
                { access: "write", path: { type: "special", value: { kind: "root" } } },
              ],
            },
          },
          { cwd: project },
        ),
        {
          fileChange: {
            text: "",
            note: "unshown",
            outside: [config, `${home}/keys`, "/"],
          },
        },
      );
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("names it for Claude's file tools, and says nothing about another field", () =>
    Effect.gen(function* () {
      const { project, config } = yield* makeLinkedProject;
      const said = (tool: string, input: Record<string, unknown>) =>
        claudeApprovalFileChange(tool, input, { cwd: project }).fileChange?.outside;
      const edit = { old_string: "a", new_string: "b" };
      assert.deepEqual(said("edit", { file_path: `${project}/notes.txt`, ...edit }), [config]);
      assert.deepEqual(said("notebookedit", { notebook_path: config, new_source: "" }), [config]);
      assert.isUndefined(said("write", { file_path: `${project}/a.txt`, content: "b" }));
      assert.isUndefined(said("bash", { file_path: config }));
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
