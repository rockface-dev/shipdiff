// oxlint-disable effecttsgo/node-builtin-import -- A story's steps are not effects.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const story = Story.make({
  name: "revert-names-lock",
  expectedFailedEffects: ["provider-thread.rollback"],
});

describe("Spec: a Git lock that a stopped program left", () => {
  it.effect("a revert names an old one, leaves it alone, and works once it is gone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "revert-names-lock-" }),
      );
      const [repository, worktreePath] = [`${folder}/repository`, `${folder}/worktree`];
      const git = (...args: ReadonlyArray<string>) =>
        NodeChildProcess.execFileSync(
          "git",
          ["-C", repository, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
          { encoding: "utf8" },
        );
      NodeFS.mkdirSync(repository);
      git("init", "-b", "main");
      NodeFS.writeFileSync(`${repository}/a.txt`, "start\n");
      git("add", "--all");
      git("commit", "-m", "initial");
      git("worktree", "add", "-b", "feature", worktreePath);
      const file = `${worktreePath}/a.txt`;
      const lock = `${repository}/.git/worktrees/worktree/index.lock`;

      const t1 = Thread.ref("revert-names-lock");
      const turn = (text: string) => [
        Story.advance("1 minute"),
        Story.when(Thread.send(t1, text)),
        ...Story.turnStarts(t1, text),
        Story.projection(t1, () => NodeFS.writeFileSync(file, `${text}\n`)),
        Story.emit(Provider.turnCompleted(t1)),
      ];
      const refused = (sentence: string) => [
        Story.when(Thread.rollback(t1, 1)),
        // The effect worker gives up after five attempts.
        ...Array.from({ length: 5 }, () => Story.advance("5 minutes")),
        Story.projection(t1, ({ thread }) => {
          assert.equal(thread.rollbackFailure?.message, sentence);
          assert.equal(NodeFS.readFileSync(file, "utf8"), "two\n");
          assert.isTrue(NodeFS.existsSync(lock));
        }),
      ];
      yield* story(
        Story.when(Thread.create(t1, { worktreePath })),
        ...turn("one"),
        ...turn("two"),
        // Its time is ahead of the story's clock: a program has only just taken it.
        Story.projection(t1, () => NodeFS.writeFileSync(lock, "")),
        ...refused(
          "Git's index is locked. Wait for other Git operations to finish, then try again.",
        ),
        // From when the story's clock began, half an hour ago.
        Story.projection(t1, () => NodeFS.utimesSync(lock, 1, 1)),
        ...refused(
          `Git's index has been locked for more than 10 minutes, probably by a Git program that was stopped. On the computer where this thread runs, close other Git programs, delete this file, then try again: ${lock}`,
        ),
        Story.projection(t1, () => NodeFS.rmSync(lock)),
        Story.when(Thread.rollback(t1, 1)),
        Story.call(Provider.rollbackThread, { threadId: t1 }),
        Story.succeed(Provider.rollbackThread),
        Story.projection(t1, () => assert.equal(NodeFS.readFileSync(file, "utf8"), "one\n")),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
