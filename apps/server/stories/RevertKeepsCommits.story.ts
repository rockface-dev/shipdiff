// oxlint-disable effecttsgo/node-builtin-import -- A story's steps are not effects.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

// The story's clock is behind the files' times, so no file stays for being older than the turn.
const story = Story.make({ name: "revert-keeps-commits" });

const lines = (first: string, last: string) => `${first}\n${"same\n".repeat(20)}${last}\n`;

const start = {
  "both.txt": lines("start", "start"),
  "changed.txt": "start\n",
  "deleted.txt": "start\n",
  "elsewhere/inside.txt": "start\n",
  "folder/inside.txt": "start\n",
  "own.txt": "start\n",
};

/** What the merged branch did, beside its line in `both.txt`. */
const merged = { "added/new.txt": "theirs\n", "changed.txt": "theirs\n", link: "-> changed.txt" };

/** A thread after its first turn, in a repository where somebody else has a branch to merge. */
const afterFirstTurn = Effect.fnUntraced(function* (t1: ThreadId) {
  const fs = yield* FileSystem.FileSystem;
  const worktreePath = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "revert-keeps-commits-" }),
  );
  const at = (file: string) => `${worktreePath}/${file}`;
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", ["-C", worktreePath, ...identity, ...args], {
      encoding: "utf8",
    });
  const put = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      NodeFS.mkdirSync(at(file).slice(0, at(file).lastIndexOf("/")), { recursive: true });
      NodeFS.writeFileSync(at(file), text);
    }
  };
  const commit = (message: string) => {
    git("add", "--all");
    git("commit", "-m", message);
  };
  git("init", "-b", "main");
  put(start);
  commit("initial");
  git("switch", "-c", "theirs");
  put({
    "added/new.txt": "theirs\n",
    "both.txt": lines("start", "theirs"),
    "changed.txt": "theirs\n",
  });
  NodeFS.symlinkSync("changed.txt", at("link"));
  NodeFS.rmSync(at("deleted.txt"));
  commit("theirs");
  git("switch", "main");
  git("switch", "-c", "links");
  NodeFS.rmSync(at("folder"), { recursive: true });
  NodeFS.symlinkSync("elsewhere", at("folder"));
  commit("a link where a folder was");
  git("switch", "main");

  const doing = (what: () => void) => Story.projection(t1, what);
  const turn = (text: string, files: Record<string, string>) => [
    Story.advance("1 minute"),
    Story.when(Thread.send(t1, text)),
    ...Story.turnStarts(t1, text),
    doing(() => put(files)),
    Story.emit(Provider.turnCompleted(t1)),
  ];
  return {
    at,
    git,
    doing,
    turn,
    commit: (message: string) => doing(() => commit(message)),
    put: (files: Record<string, string>) => doing(() => put(files)),
    merge: (branch = "theirs") => doing(() => git("merge", "--no-edit", branch)),
    first: [
      Story.when(Thread.create(t1, { worktreePath })),
      ...turn("one", { "first.txt": "turn 1\n" }),
    ],
    rewind: (options?: { readonly restoreFiles: boolean }, to = 1) => [
      Story.when(Thread.rollback(t1, to, options)),
      Story.call(Provider.rollbackThread, { threadId: t1 }),
      Story.succeed(Provider.rollbackThread),
    ],
    /** Asked again, as from a device that still shows the message, or after a restart. */
    again: [Story.advance("1 minute"), Story.when(Thread.rollback(t1, 1))],
    holds: (
      expected: Record<string, string>,
      first: Record<string, string> = { "first.txt": "turn 1\n" },
    ) =>
      doing(() => {
        const names = git("ls-files", "-z", "--cached", "--others", "--deduplicate").split("\0");
        const found = names.flatMap((name) => {
          const info = name && NodeFS.lstatSync(at(name), { throwIfNoEntry: false });
          if (!info) return [];
          return info.isSymbolicLink()
            ? [[name, `-> ${NodeFS.readlinkSync(at(name))}`]]
            : [[name, NodeFS.readFileSync(at(name), "utf8")]];
        });
        assert.deepEqual(Object.fromEntries(found), { ...first, ...expected });
      }),
  };
});

const { "deleted.txt": _, ...startWithoutDeleted } = start;
const afterMerge = { ...startWithoutDeleted, ...merged };
const onlyMerged = { ...afterMerge, "both.txt": lines("start", "theirs") };

describe("Spec: commits made since the message", () => {
  it.effect.each([true, false])(
    "what only they changed stays, and the agent's work goes also when it was committed (%s)",
    (withFiles) =>
      Effect.gen(function* () {
        const t1 = Thread.ref(`commits-stay-${withFiles}`);
        const { at, git, first, turn, doing, commit, merge, rewind, again, holds } =
          yield* afterFirstTurn(t1);
        let head = "";
        yield* story(
          ...first,
          ...turn("two", { "both.txt": lines("turn 2", "start"), "agent.txt": "turn 2\n" }),
          commit("the agent's work"),
          merge(),
          doing(() => NodeFS.writeFileSync(at("own.txt"), "mine\n")),
          commit("mine"),
          doing(() => {
            head = git("rev-parse", "HEAD");
          }),
          // The chat alone first, which leaves every file.
          ...rewind({ restoreFiles: withFiles }),
          ...(withFiles ? [] : [Story.when(Thread.rollback(t1, 1))]),
          // Both changed this one, and it goes back as a whole.
          holds({ ...afterMerge, "own.txt": "mine\n" }),
          ...again,
          holds({ ...afterMerge, "own.txt": "mine\n" }),
          doing(() => {
            assert.equal(git("rev-parse", "HEAD"), head);
            // So the next commit takes back the agent's work and nothing else.
            assert.deepEqual(git("diff", "HEAD", "--name-status").trim().split("\n"), [
              "D\tagent.txt",
              "M\tboth.txt",
            ]);
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a merge between two of the discarded turns stays", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("commits-stay-between");
      const { first, turn, merge, rewind, again, holds } = yield* afterFirstTurn(t1);
      yield* story(
        ...first,
        ...turn("two", { "agent.txt": "turn 2\n" }),
        merge(),
        ...turn("three", { "own.txt": "turn 3\n" }),
        ...rewind(),
        holds(onlyMerged),
        ...again,
        holds(onlyMerged),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("what an agent in the background did between two turns goes, not a merge there", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("commits-background");
      const { first, turn, put, commit, merge, rewind, again, holds } = yield* afterFirstTurn(t1);
      const expected = { ...onlyMerged, "changed.txt": "start\n" };
      yield* story(
        ...first,
        ...turn("two", { "agent.txt": "turn 2\n" }),
        put({ "background.txt": "background\n", "own.txt": "background\n" }),
        merge(),
        put({ "changed.txt": "background, over the merge\n" }),
        ...turn("three", { "agent.txt": "turn 3\n" }),
        commit("all of the agents' work"),
        ...rewind(),
        holds(expected),
        ...again,
        holds(expected),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a merge after an earlier rewind stays, though its turn's number is used again", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("commits-after-rewind");
      const { first, turn, merge, rewind, holds } = yield* afterFirstTurn(t1);
      yield* story(
        ...first,
        ...turn("two", { "agent.txt": "turn 2\n" }),
        ...rewind(),
        merge(),
        ...turn("three", { "own.txt": "turn 3\n" }),
        ...rewind({ restoreFiles: true }, 0),
        holds(onlyMerged, {}),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a link that a merge put where a folder was stays", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("commits-link");
      const { first, turn, merge, rewind, again, holds } = yield* afterFirstTurn(t1);
      const { "folder/inside.txt": _, ...others } = start;
      const linked = { ...others, folder: "-> elsewhere" };
      yield* story(
        ...first,
        ...turn("two", { "agent.txt": "turn 2\n", "own.txt": "turn 2\n" }),
        merge("links"),
        ...rewind(),
        holds(linked),
        ...again,
        holds(linked),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("without the snapshot of a turn's end, everything goes back as before", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("commits-without-snapshot");
      const { git, first, turn, doing, merge, rewind, holds } = yield* afterFirstTurn(t1);
      yield* story(
        ...first,
        ...turn("two", { "agent.txt": "turn 2\n" }),
        merge(),
        doing(() => {
          const refs = git("for-each-ref", "--format=%(refname)").split("\n");
          const end = refs.find((ref) => ref.endsWith("/ordinal/2"));
          assert.isDefined(end);
          git("update-ref", "-d", end!);
        }),
        ...rewind(),
        holds(start),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
