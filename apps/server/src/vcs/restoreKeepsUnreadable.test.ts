// oxlint-disable effecttsgo/node-builtin-import -- whether a lock works is asked before any test runs.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { assert, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { restoreBeforeTurn } from "../checkpointing/restoreBeforeTurn.ts";
import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import {
  findFilesAbove,
  findSkipped,
  keepWhenCleaning,
  readSkipped,
  skippedTrailers,
} from "./restoreKeepsUnreadable.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layerTest = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "restore-unreadable-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

// Windows and most root users read a file whatever its mode.
const canLock = (() => {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "restore-unreadable-"));
  const probe = NodePath.join(folder, "probe");
  try {
    NodeFS.writeFileSync(probe, "", { mode: 0 });
    NodeFS.readFileSync(probe);
    return false;
  } catch {
    return true;
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
})();

/** Until a new file gets a later time than now: file systems are some milliseconds behind. */
const pause = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const probe = yield* fs.makeTempFileScoped({ prefix: "restore-unreadable-" });
  const touch = () => {
    NodeFS.writeFileSync(probe, "probe");
    return NodeFS.statSync(probe).ctimeMs;
  };
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  yield* Effect.promise(() => expect.poll(touch, { interval: 2 }).toBeGreaterThan(now + 1));
}).pipe(Effect.scoped);

const makeWorkspace = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const top = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "restore-unreadable-" }),
  );
  const cwd = path.join(top, folder);
  yield* fs.makeDirectory(cwd, { recursive: true });
  const driver = yield* GitVcsDriver.makeVcsDriverShape();
  const git = (...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "restore-unreadable-test", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout));
  yield* git("init");
  yield* git("config", "user.email", "test@example.test");
  yield* git("config", "user.name", "Test");
  const locked = new Set<string>();
  const chmod = (file: string, mode: number) => fs.chmod(path.join(cwd, file), mode);
  const unlock = Effect.suspend(() =>
    Effect.forEach(locked, (file) => chmod(file, 0o755).pipe(Effect.ignore), { discard: true }),
  );
  yield* Effect.addFinalizer(() => unlock);
  const ref = (name: string) =>
    CheckpointRef.make(`refs/t3/checkpoints/restore-unreadable/${name}`);
  return {
    cwd,
    driver,
    fs,
    git,
    ref,
    unlock,
    path: (file: string) => path.join(cwd, file),
    lock: Effect.fnUntraced(function* (...files: ReadonlyArray<string>) {
      for (const file of files) {
        locked.add(file);
        yield* chmod(file, 0);
      }
    }),
    read: (file: string) => fs.readFileString(path.join(cwd, file)),
    write: Effect.fnUntraced(function* (file: string, contents: string) {
      yield* fs.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
      yield* fs.writeFileString(path.join(cwd, file), contents);
    }),
    capture: (name: string) =>
      driver.checkpoints.captureCheckpoint({ cwd, checkpointRef: ref(name), anySize: true }),
    /** As the app rewinds, by a server that has just started: a snapshot, then the restore. */
    rewind: Effect.fnUntraced(function* (name: string) {
      const { checkpoints } = yield* GitVcsDriver.makeVcsDriverShape();
      const input = { cwd, checkpointRef: ref(name) };
      const currentCheckpointRef = ref("pre-rewind");
      yield* checkpoints.captureCheckpoint({ cwd, checkpointRef: currentCheckpointRef });
      const prepared = yield* checkpoints.prepareRestore!(input);
      assert.isDefined(prepared);
      assert.isTrue(
        yield* checkpoints.restoreCheckpoint({ ...input, currentCheckpointRef, prepared }),
      );
    }),
  };
});

it.effect.each(canLock ? ["", "apps/w[e]b"] : [])(
  "restores leave alone what Git could not read at the checkpoint, in '%s'",
  (folder) =>
    Effect.gen(function* () {
      const at = yield* makeWorkspace(folder);
      for (const file of [
        "file.txt",
        "locked.txt",
        "gone.txt",
        "closed/tracked.txt",
        "barred/deep/tracked.txt",
      ]) {
        yield* at.write(file, "committed\n");
      }
      yield* at.git("add", ".");
      yield* at.git("commit", "-m", "initial");
      const mine = [
        "locked.txt",
        "drafts/se[c]ret *'1'.txt",
        "drafts/two\nlines ü.txt",
        "alone/only.txt",
        "closed/tracked.txt",
        "closed/deep/new.txt",
        "barred/deep/tracked.txt",
      ];
      for (const file of [...mine, "gone.txt"]) yield* at.write(file, "MINE\n");
      yield* at.fs.makeDirectory(at.path("closed/empty"));
      yield* at.lock("closed", "gone.txt", ...mine.slice(0, 4));
      // It can be listed, but nothing in it can be looked at.
      yield* at.lock("barred/deep");
      yield* at.fs.chmod(at.path("barred/deep"), 0o644);
      for (const turn of ["1", "2", "3"]) {
        yield* at.write("file.txt", `${turn}\n`);
        yield* at.write(`drafts/turn-${turn}.txt`, "turn\n");
        if (turn !== "3") yield* at.capture(turn);
      }
      yield* at.unlock;
      yield* at.fs.remove(at.path("gone.txt"));

      // Further back the second time, and the same one again.
      for (const turn of ["2", "1", "1"]) {
        yield* at.rewind(turn);
        for (const file of mine) assert.equal(yield* at.read(file), "MINE\n", `${turn}: ${file}`);
        assert.isTrue(yield* at.fs.exists(at.path("closed/empty")));
        assert.equal(yield* at.read("file.txt"), `${turn}\n`);
        assert.isFalse(yield* at.fs.exists(at.path(`drafts/turn-${Number(turn) + 1}.txt`)));
        // One that is gone comes back as far as the checkpoint has it.
        assert.equal(yield* at.read("gone.txt"), "committed\n");
        assert.equal(yield* at.git("diff", "--cached", "--name-only"), "");
      }

      // A checkpoint of before has no such record, and restores as it did.
      const tree = (yield* at.git("rev-parse", `${at.ref("1")}^{tree}`)).trim();
      const old = (yield* at.git("commit-tree", tree, "-p", "HEAD", "-m", "t3 checkpoint")).trim();
      yield* at.git("update-ref", at.ref("old"), old);
      yield* at.rewind("old");
      assert.equal(yield* at.read("locked.txt"), "committed\n");
      assert.isFalse(yield* at.fs.exists(at.path("closed/deep")));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.skipIf(!canLock)("a folder that Git still cannot read does not stop a restore", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("");
    yield* at.write("file.txt", "committed\n");
    yield* at.git("add", ".");
    yield* at.git("commit", "-m", "initial");
    const { checkpoints } = at.driver;
    assert.isNotNull(yield* checkpoints.resolveCleanHead(at.cwd));
    yield* at.capture("0");
    yield* at.write("data/kept.txt", "MINE\n");
    yield* at.lock("data");
    // Nothing else changed, but neither HEAD nor the checkpoint before says that it is there.
    assert.isNull(yield* checkpoints.resolveCleanHead(at.cwd));
    assert.isFalse(
      yield* checkpoints.copyCheckpointRefIfUnchanged({
        cwd: at.cwd,
        fromCheckpointRef: at.ref("0"),
        toCheckpointRef: at.ref("1"),
      }),
    );
    yield* at.capture("1");
    yield* at.write("file.txt", "turn\n");
    yield* at.rewind("1");
    assert.equal(yield* at.read("file.txt"), "committed\n");
    yield* at.unlock;
    assert.equal(yield* at.read("data/kept.txt"), "MINE\n");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live.each(
  !canLock
    ? []
    : [
        { locked: "before", folder: "app", submodule: false },
        { locked: "after", folder: "app", submodule: false },
        // With one, the edits before the message cannot be told apart.
        { locked: "after", folder: "", submodule: true },
      ],
)(
  "a restore keeps what is locked $locked the turn starts, submodule: $submodule",
  ({ locked, folder, submodule }) =>
    Effect.gen(function* () {
      const at = yield* makeWorkspace(folder);
      for (const file of ["file.txt", "locked.txt", "edited.txt"]) {
        yield* at.write(file, "committed\n");
      }
      yield* at.git("add", ".");
      yield* at.git("commit", "-m", "initial");
      const mine = ["locked.txt", "new/locked.txt", "old.txt"];
      if (submodule) {
        const inner = yield* makeWorkspace("");
        yield* inner.write("inner.txt", "committed\n");
        yield* inner.git("add", ".");
        yield* inner.git("commit", "-m", "inner");
        const add = ["submodule", "add", inner.cwd, "module"];
        yield* at.git("-c", "protocol.file.allow=always", ...add);
        yield* at.git("commit", "-m", "module");
        mine.push("module/inner.txt", "module/new/locked.txt");
      }
      yield* at.write("old.txt", "in the checkpoint\n");
      yield* at.capture("1");
      yield* pause;
      for (const file of [...mine, "edited.txt"]) yield* at.write(file, "MINE\n");
      if (locked === "before") yield* at.lock(...mine);
      yield* pause;
      const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
      yield* pause;
      if (locked === "after") yield* at.lock(...mine);
      yield* at.write("file.txt", "turn\n");
      yield* at.write("new/turn.txt", "turn\n");
      // Twice, since the same rewind can be asked again; then as the app does it, and without a time.
      for (const beforeTurn of [{ startedAt }, { startedAt }, "app", undefined] as const) {
        const input = { cwd: at.cwd, checkpointRef: at.ref("1") };
        const currentCheckpointRef = at.ref("pre-rewind");
        if (typeof beforeTurn === "object") {
          assert.isTrue(yield* restoreBeforeTurn(at.driver, { ...input, beforeTurn }));
        } else {
          yield* at.capture("pre-rewind");
          const now = { ...input, currentCheckpointRef };
          const turn = beforeTurn && { beforeTurn: { startedAt, currentCheckpointRef } };
          assert.isTrue(yield* restoreBeforeTurn(at.driver, { ...now, ...turn }));
        }
        assert.equal(yield* at.read("file.txt"), "committed\n");
        assert.isFalse(yield* at.fs.exists(at.path("new/turn.txt")));
        // Only the restore without a time takes back what was edited before the message.
        const edited = submodule || beforeTurn === undefined ? "committed\n" : "MINE\n";
        assert.equal(yield* at.read("edited.txt"), edited);
        // Nobody can read them now, but their size tells which text they hold.
        for (const file of mine) {
          const { size } = yield* at.fs.stat(at.path(file));
          assert.equal(Number(size), 5, `${JSON.stringify(beforeTurn)}: ${file}`);
        }
      }
      yield* at.unlock;
      for (const file of mine) assert.equal(yield* at.read(file), "MINE\n", file);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.skipIf(!canLock)("a file does not come back over a folder with an unreadable file", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("app");
    for (const file of ["file.txt", "output", "a", "folder/in.txt"]) {
      yield* at.write(file, "committed\n");
    }
    yield* at.fs.symlink("file.txt", at.path("link"));
    yield* at.git("add", ".");
    yield* at.git("commit", "-m", "initial");
    yield* at.capture("1");
    for (const file of ["output", "a", "link", "folder"]) {
      yield* at.fs.remove(at.path(file), { recursive: true });
    }
    // The last one the other way round: a file where the checkpoint has a folder.
    const unreadable = ["output/notes", "a/b/notes", "link/notes", "folder"];
    for (const file of unreadable) yield* at.write(file, "MINE\n");
    yield* at.write("output/turn.txt", "turn\n");
    yield* at.write("file.txt", "turn\n");
    yield* at.lock(...unreadable);
    yield* at.rewind("1");
    yield* at.unlock;
    for (const file of unreadable) assert.equal(yield* at.read(file), "MINE\n", file);
    assert.equal(yield* at.read("file.txt"), "committed\n");
    assert.isFalse(yield* at.fs.exists(at.path("output/turn.txt")));
    assert.equal(yield* at.git("diff", "--cached", "--name-only"), "");

    // Now the snapshot before the restore has them, so all is as in the checkpoint.
    yield* at.rewind("1");
    for (const file of ["output", "a", "link", "folder/in.txt"]) {
      assert.equal(yield* at.read(file), "committed\n", file);
    }
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.skipIf(!canLock)("what is beside a folder with an unreadable file comes back", () =>
  Effect.gen(function* () {
    const at = yield* makeWorkspace("app");
    const beside = ["x.txt", "a/x.txt", "a/b/y.txt", "a/b/c/z.txt"];
    for (const file of beside) yield* at.write(file, "committed\n");
    yield* at.git("add", ".");
    yield* at.git("commit", "-m", "initial");
    yield* at.capture("1");
    for (const file of beside) yield* at.write(file, "turn\n");
    yield* at.write("a/b/c/notes", "MINE\n");
    yield* at.lock("a/b/c/notes");
    yield* at.rewind("1");
    yield* at.unlock;
    assert.equal(yield* at.read("a/b/c/notes"), "MINE\n");
    for (const file of beside) assert.equal(yield* at.read(file), "committed\n", file);

    // Each depth by itself, so that Git's answer does not grow with what is beside them.
    const asked: Array<ReadonlyArray<string>> = [];
    yield* findFilesAbove(["a/b/notes", "a/c/notes", "d/notes", "top"], (folders) => {
      asked.push(folders);
      return Effect.succeed({ stdout: "" });
    });
    assert.deepEqual(asked, [
      [":(literal)a", ":(literal)d"],
      [":(literal)a/b", ":(literal)a/c"],
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.each(canLock ? ["locked", "overruled"] : [])(
  "what the ignore file named at the checkpoint stays when the turn has %s it",
  (how) =>
    Effect.gen(function* () {
      const at = yield* makeWorkspace("");
      yield* at.write(".gitignore", "*.log\n");
      yield* at.write("file.txt", "committed\n");
      yield* at.git("add", ".");
      yield* at.git("commit", "-m", "initial");
      const mine = ["my.log", "data/beside.log", "data/locked.log"];
      for (const file of mine) yield* at.write(file, "MINE\n");
      yield* at.capture("1");
      yield* at.write("file.txt", "turn\n");
      yield* at.write("turn.txt", "turn\n");
      yield* at.lock("data/locked.log");
      if (how === "locked") yield* at.lock(".gitignore");
      else yield* at.write("data/.gitignore", "!*.log\n");
      yield* at.rewind("1");
      yield* at.unlock;
      for (const file of mine) assert.equal(yield* at.read(file), "MINE\n", file);
      assert.equal(yield* at.read(".gitignore"), "*.log\n");
      assert.isFalse(yield* at.fs.exists(at.path("data/.gitignore")));
      assert.equal(yield* at.read("file.txt"), "committed\n");
      assert.isFalse(yield* at.fs.exists(at.path("turn.txt")));
      assert.equal(yield* at.git("ls-files"), ".gitignore\nfile.txt\n");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it("finds the skipped paths in Git's messages, and again in a checkpoint's", () => {
  const stderr = [
    "warning: could not open directory 'app/data/': Permission denied",
    "warning: could not open directory 'other/': Permission denied",
    'error: open("app/it\'s.txt"): Permission denied',
    "error: unable to index file 'app/it's.txt'",
    "error: unable to index file 'app/it's.txt'",
    "app/barred/deep/a: b.txt: Permission denied",
    "app/top.txt: Permission denied",
    "fatal: updating files failed",
    "",
  ].join("\n");
  const skipped = findSkipped(stderr, "app/");
  assert.deepEqual(skipped, ["data", "it's.txt", "barred/deep"]);
  const odd = [...skipped, 'a "b"\n\\c ', "ü\u2028x"];
  assert.deepEqual(readSkipped(`t3 checkpoint${skippedTrailers(odd)}\n`), odd);
  assert.deepEqual(readSkipped("t3 checkpoint ref=1\n\nT3-Captured-At: 1\n"), []);
  assert.deepEqual(keepWhenCleaning(["a*b"], undefined), ["-e", "**/a\\*b"]);
});
