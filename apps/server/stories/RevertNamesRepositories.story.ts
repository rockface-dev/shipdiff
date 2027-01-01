// oxlint-disable effecttsgo/node-builtin-import -- A story's steps are not effects.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const story = Story.make({ name: "revert-names-repositories" });

describe("Spec: a repository made in the folder after the thread began", () => {
  it.effect.each(["left beside it", "committed with it"])(
    "a revert leaves it as it is and names it, %s",
    (how) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const worktreePath = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "revert-names-repositories-" }),
        );
        const at = (file: string) => `${worktreePath}/${file}`;
        const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
        const git = (folder: string, ...args: ReadonlyArray<string>) =>
          NodeChildProcess.execFileSync("git", ["-C", folder, ...identity, ...args], {
            encoding: "utf8",
            stdio: "pipe",
          });
        const commitAll = (folder: string) => {
          git(folder, "add", "--all");
          git(folder, "commit", "-m", "all");
        };
        git(worktreePath, "init", "-b", "main");
        NodeFS.writeFileSync(at("a.txt"), "start\n");
        commitAll(worktreePath);

        const t1 = Thread.ref(`revert-names-repositories-${how.slice(0, 4)}`);
        const turn = (text: string, work: () => void) => [
          Story.advance("1 minute"),
          Story.when(Thread.send(t1, text)),
          ...Story.turnStarts(t1, text),
          Story.projection(t1, work),
          Story.emit(Provider.turnCompleted(t1)),
        ];
        const names = (repositories: ReadonlyArray<string>) =>
          Story.projection(t1, ({ thread }) => {
            assert.deepEqual(thread.rollbackUnrestored?.repositories, repositories);
            assert.equal(thread.rollbackUnrestored?.requestId, thread.rollbackRequestId);
            assert.equal(NodeFS.readFileSync(at("a.txt"), "utf8"), "one\n");
            assert.equal(NodeFS.readFileSync(at("libs/mine/b.txt"), "utf8"), "two\n");
          });
        yield* story(
          Story.when(Thread.create(t1, { worktreePath })),
          ...turn("one", () => NodeFS.writeFileSync(at("a.txt"), "one\n")),
          Story.projection(t1, () => {
            NodeFS.mkdirSync(at("libs/mine"), { recursive: true });
            NodeFS.writeFileSync(at("libs/mine/b.txt"), "mine\n");
            git(at("libs/mine"), "init", "-b", "main");
            commitAll(at("libs/mine"));
          }),
          ...turn("two", () => {
            NodeFS.writeFileSync(at("a.txt"), "two\n");
            NodeFS.writeFileSync(at("libs/mine/b.txt"), "two\n");
            if (how === "committed with it") commitAll(worktreePath);
          }),
          Story.when(Thread.rollback(t1, 1)),
          Story.call(Provider.rollbackThread, { threadId: t1 }),
          Story.succeed(Provider.rollbackThread),
          names(["libs/mine"]),
          // Asked again, as from a second device that still shows the message.
          Story.advance("1 minute"),
          Story.when(Thread.rollback(t1, 1)),
          names(["libs/mine"]),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
