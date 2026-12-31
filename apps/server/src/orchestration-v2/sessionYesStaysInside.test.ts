import { assert, describe, it } from "@effect/vitest";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { type CodexAsk, codexCards, makeProjectFolder } from "../../testkit/ApprovalCards.ts";
import * as ServerSettings from "../serverSettings.ts";

const TestLayer = Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest());

describe("Always allow this session, for a file change of Codex", () => {
  it.effect("answers for the thread's folders, and asks again for a file elsewhere", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { home, project } = yield* makeProjectFolder;
      yield* fileSystem.makeDirectory(`${home}/keys`);
      yield* fileSystem.makeDirectory(`${home}/other`);
      yield* fileSystem.writeFileString(`${home}/keys/config`, "Host a\n");
      yield* fileSystem.symlink(`${home}/keys/config`, `${project}/notes.txt`);
      yield* fileSystem.writeFileString(`${project}/a.txt`, "a\n");
      yield* fileSystem.symlink(`${project}/a.txt`, `${home}/keys/link`);
      const update = (id: string, path: string, movePath: string | null = null): CodexAsk => ({
        id,
        changes: [
          { path, kind: { type: "update", move_path: movePath }, diff: "@@ -1 +1 @@\n-a\n+b" },
        ],
      });
      const { cards, answers } = yield* codexCards(
        { cwd: project, workspace: { folders: [], extraRoots: [`${home}/other`] } },
        [
          { ...update("first", `${project}/a.txt`), decision: "acceptForSession" },
          update("inside", `${project}/src/b.txt`),
          update("other-folder", `${home}/other/c.txt`),
          update("dots", `${project}/../../keys/config`),
          update("link", `${project}/notes.txt`),
          update("moved", `${project}/a.txt`, `${home}/keys/a.txt`),
          { ...update("folder", `${project}/a.txt`), grantRoot: home },
          // Which files it changes is not known.
          { id: "untold" },
          { id: "nothing", changes: [] },
          { id: "folder-alone", changes: [], grantRoot: project },
          // A rename may replace the link itself, and that lies elsewhere.
          update("over-link", `${project}/a.txt`, `${home}/keys/link`),
          // It had only the first file when it was announced.
          { ...update("grown", `${project}/a.txt`), updated: update("", `${home}/b.txt`).changes },
          { ...update("former", `${project}/a.txt`), former: true },
          { ...update("former-link", `${project}/notes.txt`), former: true },
          update("inside-again", `${project}/a.txt`),
        ],
      );
      // For this one change: a yes for the session would keep Codex from asking about the file again.
      const yes = "accept";
      assert.deepEqual(answers, {
        first: "acceptForSession",
        inside: yes,
        "other-folder": yes,
        dots: "decline",
        link: "decline",
        moved: "decline",
        folder: "decline",
        untold: "decline",
        nothing: "decline",
        "folder-alone": "decline",
        "over-link": "decline",
        grown: "decline",
        former: "approved",
        "former-link": { denied: { rejection: "User declined the request." } },
        "inside-again": yes,
      });
      assert.sameMembers(Object.keys(cards), [
        "first",
        "dots",
        "link",
        "moved",
        "folder",
        "untold",
        "nothing",
        "folder-alone",
        "over-link",
        "grown",
        "former-link",
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
