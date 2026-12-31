// oxlint-disable effecttsgo/node-builtin-import -- A story's steps are not effects.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { Provider, Story, type Steps, Thread } from "../testkit/story/Story.ts";

// A story's clock stands still, long before the time Git gives a snapshot. So each snapshot here is
// ready only after its run was noted as started, as with a session that is alive already.
const story = Story.make({ name: "turn-start" });

/** A thread in a repository of its own, whose first turn wrote `notes.txt`. */
const afterFirstTurn = Effect.fnUntraced(function* (
  t1: ThreadId,
  duringFirst: ReadonlyArray<Steps> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const worktreePath = yield* fs.makeTempDirectoryScoped({ prefix: "turn-start-story-" });
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", ["-C", worktreePath, ...args], { encoding: "utf8" });
  git("init", "-b", "main");
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
  git(...identity, "commit", "--allow-empty", "-m", "initial");
  const write = (text: string, file = "notes.txt") =>
    Story.projection(t1, () => NodeFS.writeFileSync(`${worktreePath}/${file}`, text));
  const starts = () =>
    git("for-each-ref", "--format=%(refname)")
      .split("\n")
      .filter((ref) => ref.endsWith("-start"));
  return {
    write,
    starts,
    /** Keeps the folder from being kept for the message whose run has this number. */
    blockStart: (ordinal: number) =>
      Story.projection(t1, () => {
        // Git cannot make a ref where others are below its name.
        git("update-ref", starts()[0]!.replace(/\d+-start$/, `${ordinal}-start/taken`), "HEAD");
      }),
    first: [
      Story.when(Thread.create(t1, { worktreePath })),
      Story.when(Thread.send(t1, "one")),
      ...Story.turnStarts(t1, "one"),
      write("turn 1\n"),
      ...duringFirst,
      Story.emit(Provider.turnCompleted(t1)),
    ],
    /** A message, whose run has this number, and a turn that writes over the user's text. */
    message: (ordinal: number, text: string, found: string) => [
      Story.advance("1 minute"),
      Story.when(Thread.send(t1, text)),
      ...Story.turnStarts(t1, text),
      Story.projection(t1, () => {
        const start = starts().find((ref) => ref.endsWith(`/ordinal/${ordinal}-start`));
        assert.equal(git("show", `${start}:notes.txt`), found);
      }),
      write(`turn ${ordinal}\n`),
      write(`turn ${ordinal}\n`, "turn.txt"),
      Story.emit(Provider.turnCompleted(t1)),
    ],
    /** "Edit from here" on the message after the first turn, with the files. */
    rewind: [
      Story.when(Thread.rollback(t1, 1)),
      Story.call(Provider.rollbackThread, { threadId: t1 }),
      Story.succeed(Provider.rollbackThread),
    ],
    /** Asked again, as from a device that still shows the message. */
    again: [Story.advance("1 minute"), Story.when(Thread.rollback(t1, 1))],
    holds: (files: Record<string, string>) =>
      Story.projection(t1, () => {
        const names = NodeFS.readdirSync(worktreePath).filter((name) => name !== ".git");
        const text = (name: string) => NodeFS.readFileSync(`${worktreePath}/${name}`, "utf8");
        assert.deepEqual(Object.fromEntries(names.map((name) => [name, text(name)])), files);
      }),
  };
});

describe("Spec: the folder as a message found it", () => {
  it.effect("a rewind gives back what the user wrote before the message", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("turn-start");
      const { first, write, message, rewind, again, holds } = yield* afterFirstTurn(t1);
      yield* story(
        ...first,
        write("mine\n"),
        write("mine\n", "own.txt"),
        ...message(2, "two", "mine\n"),
        ...rewind,
        Story.runs(t1, ["completed", "rolled_back"]),
        holds({ "notes.txt": "mine\n", "own.txt": "mine\n" }),
        ...again,
        holds({ "notes.txt": "mine\n", "own.txt": "mine\n" }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("so does the rewind of the message that came after a rewind, asked twice", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("turn-start-after-rewind");
      const { first, write, message, rewind, again, holds } = yield* afterFirstTurn(t1);
      yield* story(
        ...first,
        write("mine\n"),
        write("mine\n", "given up.txt"),
        ...message(2, "two", "mine\n"),
        ...rewind,
        write("mine, second\n"),
        write("mine, second\n", "given up.txt"),
        ...message(3, "three", "mine, second\n"),
        ...rewind,
        Story.runs(t1, ["completed", "rolled_back", "rolled_back"]),
        holds({ "notes.txt": "mine, second\n", "given up.txt": "mine, second\n" }),
        ...again,
        holds({ "notes.txt": "mine, second\n", "given up.txt": "mine, second\n" }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("so does the rewind after a queued message that joined the turn before", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("turn-start-joined");
      const { first, write, message, rewind, again, holds } = yield* afterFirstTurn(t1, [
        Story.when(Thread.queue(t1, "two")),
        Story.when(Thread.promoteQueued(t1)),
        Story.call(Provider.steerTurn, { threadId: t1, text: "two" }),
        Story.succeed(Provider.steerTurn),
      ]);
      yield* story(
        ...first,
        write("mine\n"),
        ...message(3, "three", "mine\n"),
        ...rewind,
        holds({ "notes.txt": "mine\n" }),
        ...again,
        holds({ "notes.txt": "mine\n" }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a rewind takes back two queued messages that ran in the other order", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("turn-start-reordered");
      const { first, write, rewind, again, holds } = yield* afterFirstTurn(t1, [
        Story.when(Thread.queue(t1, "two")),
        Story.when(Thread.queue(t1, "three")),
        Story.when(Thread.reorderQueued(t1, 1, 0)),
      ]);
      yield* story(
        ...first,
        ...Story.turnStarts(t1, "three"),
        // Run numbers follow the order of the starts: the message left behind gets a new one.
        Story.projection(t1, ({ runs }) =>
          assert.deepEqual(
            runs.map(({ ordinal, status }) => `${ordinal} ${status}`),
            ["1 completed", "2 queued", "3 running"],
          ),
        ),
        write("turn three\n"),
        write("turn three\n", "three.txt"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.advance("1 minute"),
        ...Story.turnStarts(t1, "two"),
        Story.projection(t1, ({ runs }) =>
          assert.deepEqual(
            runs.map(({ ordinal, status }) => `${ordinal} ${status}`),
            ["1 completed", "3 completed", "4 running"],
          ),
        ),
        write("turn two\n"),
        write("turn two\n", "two.txt"),
        Story.emit(Provider.turnCompleted(t1)),
        ...rewind,
        holds({ "notes.txt": "turn 1\n" }),
        ...again,
        holds({ "notes.txt": "turn 1\n" }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a turn's checkpoint says whether its message has one", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("turn-start-noted");
      const { first, write, starts, blockStart, rewind, holds } = yield* afterFirstTurn(t1);
      const turn = (ordinal: number, text: string) => [
        Story.advance("1 minute"),
        Story.when(Thread.send(t1, text)),
        ...Story.turnStarts(t1, text),
        write(`turn ${ordinal}\n`),
        Story.emit(Provider.turnCompleted(t1)),
      ];
      yield* story(
        ...first,
        write("mine\n"),
        blockStart(2),
        ...turn(2, "two"),
        ...turn(3, "three"),
        Story.projection(t1, ({ checkpoints }) => {
          assert.deepEqual(
            checkpoints
              .filter(({ appRunOrdinal }) => appRunOrdinal !== null)
              .map(({ appRunOrdinal, startSaved }) => [appRunOrdinal, startSaved]),
            [
              [1, true],
              [2, undefined],
              [3, true],
            ],
          );
          assert.isFalse(starts().some((ref) => ref.endsWith("/2-start")));
        }),
        // What the note is for: the user's text went.
        ...rewind,
        holds({ "notes.txt": "turn 1\n" }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a message sent into the running turn takes no snapshot of its own", () =>
    Effect.gen(function* () {
      const t1 = Thread.ref("turn-start-steered");
      const { first, starts } = yield* afterFirstTurn(t1, [
        Story.when(Thread.steer(t1, "more")),
        Story.call(Provider.steerTurn, { threadId: t1, text: /more/ }),
        Story.succeed(Provider.steerTurn),
      ]);
      yield* story(
        ...first,
        Story.projection(t1, () => assert.lengthOf(starts(), 1)),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
