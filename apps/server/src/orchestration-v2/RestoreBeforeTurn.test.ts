// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no time of the last change.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  EventId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import type { BeforeTurn } from "../checkpointing/restoreBeforeTurn.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  makeCheckpoint,
  makeCheckpointScope,
  makeRollbackAdapter,
  workspaceFoldersTestLayer,
} from "../../testkit/CheckpointFixtures.ts";
import {
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("before-turn-instance");
const threadId = ThreadId.make("before-turn");
const providerThreadId = ProviderThreadId.make("before-turn-provider");
const scopeId = CheckpointScopeId.make("before-turn-scope");

const makeLayer = (worktreesDir: string) => {
  const databaseLayer = SqlitePersistence.layerMemory;
  const configLayer = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) => ({ ...config, worktreesDir })),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-before-turn-" })));
  const vcsLayer = Layer.fresh(VcsDriverRegistry.layer).pipe(Layer.provide(VcsProcess.layer));
  const checkpointsLayer = Layer.fresh(CheckpointService.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        Layer.fresh(CheckpointStore.layer).pipe(Layer.provide(vcsLayer)),
        workspaceFoldersTestLayer(),
      ),
    ),
  );
  const projectsLayer = ProjectStore.layer.pipe(Layer.provide(databaseLayer));
  const runtimeLayer = ProviderReplayHarness.layerWithRegistry(
    { name: "restore-before-turn" },
    ProviderAdapterRegistry.layerFromAdapters([makeRollbackAdapter({ instanceId, driver })]),
    {
      databaseLayer,
      runEffectWorker: false,
      settings: { providerInstances: { [instanceId]: { driver, enabled: true } } },
    },
  );
  const services = Layer.mergeAll(projectsLayer, runtimeLayer, checkpointsLayer);
  return Layer.mergeAll(
    services,
    VcsProcess.layer,
    Layer.fresh(CheckpointRollbackService.layer).pipe(
      Layer.provide(
        Layer.mergeAll(
          services,
          configLayer,
          ServerSettings.layerTest(),
          ThreadCommandExecutor.layer,
          IdAllocator.layer,
          layerNoTaskFolders,
          GitWorkflowService.layerGitOnly.pipe(
            Layer.provide(vcsLayer),
            Layer.provide(GitVcsDriver.layer.pipe(Layer.provide(configLayer))),
          ),
        ),
      ),
    ),
  ).pipe(Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)));
};

/** A thread in a worktree of its own, with the first snapshot taken. */
const withWorktree = <A, E, R>(
  use: (worktree: {
    readonly cwd: string;
    readonly repoDir: string;
    readonly scope: ReturnType<typeof makeCheckpointScope>;
    readonly git: (...args: ReadonlyArray<string>) => Effect.Effect<string>;
    readonly write: (file: string, contents: string) => Effect.Effect<void>;
    /** The contents of every file, by path. */
    readonly files: Effect.Effect<Record<string, string>>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-before-turn-" }),
    );
    const repoDir = path.join(parent, "repo");
    const worktreesDir = path.join(parent, "worktrees");
    const cwd = path.join(worktreesDir, "worktree");
    yield* Effect.gen(function* () {
      const vcsProcess = yield* VcsProcess.VcsProcess;
      const git = (...args: ReadonlyArray<string>) =>
        vcsProcess
          .run({
            operation: "RestoreBeforeTurn.test",
            command: "git",
            cwd: args[0]!,
            args: args.slice(1),
          })
          .pipe(
            Effect.map(({ stdout }) => stdout),
            Effect.orDie,
          );
      const write = (file: string, contents: string) =>
        fs
          .makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(path.join(cwd, file), contents)), Effect.orDie);
      yield* fs.makeDirectory(worktreesDir);
      yield* git(parent, "init", "-b", "main", repoDir);
      yield* git(repoDir, "config", "user.email", "test@example.test");
      yield* git(repoDir, "config", "user.name", "Test");
      yield* fs.writeFileString(path.join(repoDir, "app.py"), "start\n");
      yield* fs.writeFileString(path.join(repoDir, "both.py"), "start\n");
      yield* git(repoDir, "add", ".");
      yield* git(repoDir, "commit", "-m", "initial");
      yield* git(repoDir, "worktree", "add", "-b", "feature", cwd);
      const scope = makeCheckpointScope(threadId, scopeId, yield* DateTime.now, {
        providerThreadId,
        cwd,
      });
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      yield* checkpoints.captureBaseline({ scope, ordinalWithinScope: 0 });
      yield* pause;
      yield* use({
        cwd,
        repoDir,
        scope,
        git: (...args) => git(cwd, ...args),
        write,
        files: git(cwd, "ls-files", "-z", "--cached", "--others", "--deduplicate").pipe(
          Effect.flatMap((list) =>
            Effect.forEach(list.split("\0").filter(Boolean), (file) =>
              fs.readFileString(path.join(cwd, file)).pipe(
                Effect.map((contents) => [[file, contents.trim()] as const]),
                Effect.orElseSucceed(() => []),
              ),
            ),
          ),
          Effect.map((entries) => Object.fromEntries(entries.flat())),
        ),
      });
    }).pipe(Effect.provide(makeLayer(worktreesDir)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const changedAt = (file: string) =>
  Effect.promise(() => NodeFSP.stat(file).then((info) => info.ctimeMs));

/** Until a new file gets a time that much later: file systems are some milliseconds behind. */
const waitFor = Effect.fnUntraced(
  function* (milliseconds: number) {
    const fs = yield* FileSystem.FileSystem;
    const probe = yield* fs.makeTempFileScoped({ prefix: "t3-before-turn-" });
    const touch = () =>
      NodeFSP.writeFile(probe, "probe")
        .then(() => NodeFSP.stat(probe))
        .then((info) => info.ctimeMs);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const touched = expect.poll(touch, { interval: 2, timeout: 5_000 });
    yield* Effect.promise(() => touched.toBeGreaterThan(now + milliseconds));
  },
  Effect.scoped,
  Effect.orDie,
);
const pause = waitFor(1);

const capture = Effect.fnUntraced(function* (
  scope: ReturnType<typeof makeCheckpointScope>,
  ordinal: number,
) {
  const checkpoints = yield* CheckpointService.CheckpointServiceV2;
  const checkpoint = yield* checkpoints.capture({
    scope,
    runId: RunId.make(`run-${ordinal}`),
    nodeId: NodeId.make(`node-${ordinal}`),
    ordinalWithinScope: ordinal,
    appRunOrdinal: ordinal,
    capturedAt: yield* DateTime.now,
  });
  yield* pause;
  return checkpoint;
});

/** Between what the user did before a message and what its turn does. */
const turnStart = Effect.gen(function* () {
  yield* pause;
  const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
  yield* pause;
  return startedAt;
});

/**
 * A message, in the server's order: its run is noted as started when the session is ready, and the
 * turn then waits for the snapshot, which can still be on its way.
 */
const send = Effect.fnUntraced(function* (
  scope: ReturnType<typeof makeCheckpointScope>,
  ordinal: number,
  meanwhile: ReturnType<typeof waitFor> = pause,
) {
  const checkpoints = yield* CheckpointService.CheckpointServiceV2;
  const startedAt = yield* turnStart;
  yield* meanwhile;
  yield* checkpoints.captureBaseline({
    scope,
    ordinalWithinScope: ordinal - 1,
    runOrdinal: ordinal,
  });
  yield* pause;
  return { startedAt, runOrdinal: ordinal };
});

/** What the server's database has of a thread whose runs come after the first checkpoint. */
const recordThread = Effect.fnUntraced(function* (
  worktree: {
    readonly cwd: string;
    readonly repoDir: string;
    readonly scope: ReturnType<typeof makeCheckpointScope>;
  },
  checkpointId: CheckpointId,
  createdAt: DateTime.Utc,
  runs: ReadonlyArray<{
    readonly startedAt: DateTime.Utc;
    readonly endedAt: DateTime.Utc;
    readonly turn: "started" | "none" | "unconfirmed";
  }>,
) {
  const modelSelection = { instanceId, model: "test" };
  yield* (yield* ProjectStore.ProjectStoreV2).apply({
    sequence: 0,
    eventId: EventId.make("before-turn:project"),
    aggregateKind: "project",
    aggregateId: ProjectId.make("before-turn-project"),
    occurredAt: DateTime.formatIso(createdAt),
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId: ProjectId.make("before-turn-project"),
      title: "Project",
      workspaceRoot: worktree.repoDir,
      defaultModelSelection: null,
      scripts: [],
      createdAt: DateTime.formatIso(createdAt),
      updatedAt: DateTime.formatIso(createdAt),
    },
  });
  const events = yield* EventSink.EventSinkV2;
  yield* events.write({
    events: [
      threadCreatedEvent(
        "before-turn:thread",
        makeThread(threadId, createdAt, {
          projectId: ProjectId.make("before-turn-project"),
          providerInstanceId: instanceId,
          modelSelection,
          worktreePath: worktree.cwd,
          branch: "feature",
          activeProviderThreadId: providerThreadId,
        }),
      ),
      providerThreadUpdatedEvent(
        "before-turn:provider-thread",
        makeProviderThread(threadId, providerThreadId, createdAt, {
          driver,
          providerInstanceId: instanceId,
          providerSessionId: ProviderSessionId.make("before-turn-session"),
          nativeThreadRef: { driver, nativeId: "before-turn-native", strength: "strong" },
        }),
      ),
      checkpointScopeCreatedEvent("before-turn:scope", worktree.scope),
      checkpointCapturedEvent(
        "before-turn:checkpoint",
        makeCheckpoint(threadId, scopeId, 0, createdAt, {
          id: checkpointId,
          ref: yield* CheckpointService.checkpointRefForScopeOrdinal({
            scopeId,
            ordinalWithinScope: 0,
          }),
        }),
      ),
    ],
  });
  for (const [index, { startedAt, endedAt, turn }] of runs.entries()) {
    const ordinal = index + 1;
    const runId = RunId.make(`before-turn-run-${ordinal}`);
    const attemptId = RunAttemptId.make(`before-turn-attempt-${ordinal}`);
    const nodeId = NodeId.make(`before-turn-node-${ordinal}`);
    yield* events.write({
      events: [
        runEvent(
          `before-turn:run-${ordinal}`,
          "run.created",
          makeRun(threadId, runId, startedAt, {
            ordinal,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            activeAttemptId: attemptId,
            ...(turn === "started" ? {} : { status: "failed", startedAt: null }),
          }),
        ),
        {
          id: EventId.make(`before-turn:attempt-${ordinal}`),
          type: "run-attempt.created",
          threadId,
          runId,
          providerInstanceId: instanceId,
          occurredAt: startedAt,
          payload: {
            id: attemptId,
            runId,
            attemptOrdinal: 1,
            rootNodeId: nodeId,
            providerInstanceId: instanceId,
            providerThreadId,
            providerTurnId: null,
            reason: "initial",
            status: "completed",
            startedAt: null,
            completedAt: null,
          },
        },
      ],
    });
    if (turn === "none") continue;
    yield* events.write({
      events: [
        {
          id: EventId.make(`before-turn:provider-turn-${ordinal}`),
          type: "provider-turn.updated",
          threadId,
          providerInstanceId: instanceId,
          occurredAt: startedAt,
          payload: {
            id: ProviderTurnId.make(`before-turn-provider-turn-${ordinal}`),
            providerThreadId,
            nodeId,
            runAttemptId: attemptId,
            nativeTurnRef: null,
            ordinal,
            status: "completed",
            startedAt,
            completedAt: endedAt,
          },
        },
      ],
    });
  }
});

it.live.each([
  { name: "asked twice", first: true, turn: "started" as const, found: false },
  { name: "after the chat alone was", first: false, turn: "started" as const, found: false },
  { name: "when no agent was reached", first: true, turn: "none" as const, found: false },
  { name: "never confirmed as started", first: true, turn: "unconfirmed" as const, found: false },
  { name: "captured and asked twice", first: true, turn: "started" as const, found: true },
  { name: "captured, after the chat", first: false, turn: "started" as const, found: true },
  { name: "captured, not confirmed", first: true, turn: "unconfirmed" as const, found: true },
])("Edit from here keeps what the user did before the message, $name", ({ first, turn, found }) =>
  withWorktree(({ cwd, repoDir, scope, git, write, files }) =>
    Effect.gen(function* () {
      const checkpointId = CheckpointId.make("before-turn-checkpoint");

      yield* write("app.py", "mine\n");
      yield* write("notes/mine.txt", "mine\n");
      yield* write("odd [n]*me.txt", "mine\n");
      yield* write("both.py", "mine\n");
      const before = yield* changedAt(`${cwd}/app.py`);
      yield* pause;
      const startedAt = yield* DateTime.now;
      yield* (yield* CheckpointService.CheckpointServiceV2).captureBaseline({
        scope,
        ordinalWithinScope: 0,
        ...(found ? { runOrdinal: 1 } : {}),
      });
      yield* pause;
      if (turn !== "none") {
        yield* write("two.txt", "turn\n");
        yield* write("notes/turn.txt", "turn\n");
        yield* write("both.py", "turn\n");
      }

      yield* recordThread({ cwd, repoDir, scope }, checkpointId, startedAt, [
        { startedAt, endedAt: startedAt, turn },
      ]);

      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      const rewind = { threadId, providerThreadId, checkpointId, scopeId };
      yield* service.execute({ ...rewind, restoreFiles: first });
      // The run is rolled back by now, as when a second device still shows the question.
      yield* service.execute({ ...rewind, restoreFiles: true });
      const beforeMessage = {
        "app.py": "mine",
        "notes/mine.txt": "mine",
        "odd [n]*me.txt": "mine",
        // A turn wrote over it. Only a snapshot has what was there before.
        "both.py": found || turn === "none" ? "mine" : "start",
      };
      assert.deepEqual(yield* files, beforeMessage);
      // Not even written anew: a second try would take it for the turn's.
      assert.equal(yield* changedAt(`${cwd}/app.py`), before);
      const refs = yield* git("for-each-ref");
      assert.notInclude(refs, "pre-rewind");
      assert[found ? "include" : "notInclude"](refs, "/1-start");
      if (!found) return;
      // Asked again after changes by hand, in place and as a new file: none of them goes missing.
      for (const file of ["both.py", "notes/mine.txt"]) {
        yield* pause;
        yield* write(file, "by hand\n");
        yield* write("copy.tmp", "by hand\n");
        yield* Effect.promise(() => NodeFSP.rename(`${cwd}/copy.tmp`, `${cwd}/app.py`));
        yield* pause;
        yield* service.execute({ ...rewind, restoreFiles: true });
        assert.deepEqual(yield* files, beforeMessage);
      }
    }),
  ),
);

it.live("a rewind that is cut off while it looks for repositories that stay is not undone", () =>
  withWorktree(({ cwd, repoDir, scope, git, write, files }) =>
    Effect.gen(function* () {
      const checkpointId = CheckpointId.make("before-turn-checkpoint");
      yield* write("vendor/b.txt", "theirs\n");
      yield* git("init", "-b", "main", "vendor");
      yield* pause;
      const startedAt = yield* DateTime.now;
      yield* pause;
      yield* write("app.py", "turn\n");
      yield* recordThread({ cwd, repoDir, scope }, checkpointId, startedAt, [
        { startedAt, endedAt: startedAt, turn: "started" },
      ]);
      // Git waits for its rules from there until someone writes, and only the look asks for them.
      const rules = `${cwd}/vendor/.git/info/exclude`;
      yield* Effect.promise(() => NodeFSP.rm(rules, { force: true }));
      NodeChildProcess.execFileSync("mkfifo", [rules]);

      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      const rewind = yield* service
        .execute({ threadId, providerThreadId, checkpointId, scopeId, restoreFiles: true })
        .pipe(Effect.forkChild);
      // It opens only when there is a reader.
      const flags = NodeFSP.constants.O_WRONLY | NodeFSP.constants.O_NONBLOCK;
      const handles: Array<NodeFSP.FileHandle> = [];
      const open = () => NodeFSP.open(rules, flags).then((handle) => handles.push(handle));
      yield* Effect.promise(() => expect.poll(open, { timeout: 20_000 }).toBe(1));
      yield* Fiber.interrupt(rewind);
      yield* Effect.promise(() => handles[0]!.close());

      assert.equal((yield* files)["app.py"], "start");
      assert.notInclude(yield* git("for-each-ref"), "pre-rewind");
    }),
  ),
);

it.live.each(["lib/a.txt", "lib"])("a revert does not go through a link made where %s was", (was) =>
  withWorktree(({ cwd, repoDir, scope, git, write, files }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      yield* write(was, "start\n");
      yield* pause;
      const checkpoint = yield* capture(scope, 1);
      // Ignored, it is no file to Git, as a junction on Windows is none.
      const outside = `${repoDir}/../outside`;
      yield* fs.makeDirectory(outside);
      yield* fs.writeFileString(`${outside}/a.txt`, "outside\n");
      yield* fs.writeFileString(`${repoDir}/.git/info/exclude`, "lib\n");
      yield* fs.remove(`${cwd}/lib`, { recursive: true });
      yield* fs.symlink(outside, `${cwd}/lib`);
      yield* write("app.py", "mine\n");
      const turnStartedAt = yield* turnStart;
      yield* checkpoints.restore({
        targets: [{ scope, checkpoint }],
        scopes: [scope],
        beforeTurn: { startedAt: turnStartedAt },
      });
      assert.equal(yield* fs.readFileString(`${outside}/a.txt`), "outside\n");
      const now = yield* Effect.promise(() => NodeFSP.lstat(`${cwd}/lib`));
      assert.isFalse(now.isSymbolicLink());
      assert.equal(yield* fs.readFileString(`${cwd}/${was}`), "start\n");
      // The old restore, which takes the link away first, also undoes this.
      assert.equal((yield* files)["app.py"], "start");
      assert.notInclude(yield* git("for-each-ref"), "-start");
    }),
  ),
);

it.live("a second revert further back undoes what the first one kept", () =>
  withWorktree(({ scope, git, write, files }) =>
    Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const turn = Effect.fnUntraced(function* (ordinal: number, edits: Effect.Effect<void>) {
        const startedAt = yield* turnStart;
        yield* edits;
        return { startedAt, checkpoint: yield* capture(scope, ordinal) };
      });
      const start = yield* checkpoints.materializeBaselineCheckpoint({
        scope,
        ordinalWithinScope: 0,
        nodeId: NodeId.make("node-0"),
        capturedAt: yield* DateTime.now,
      });

      yield* write("first.txt", "mine\n");
      const first = yield* turn(1, write("lib/a.txt", "turn 1\n"));
      yield* write("second.txt", "mine\n");
      yield* write("app.py", "mine\n");
      const renames = git("mv", "both.py", "renamed.py").pipe(
        Effect.andThen(git("add", "lib")),
        Effect.andThen(git("mv", "lib", "moved")),
        Effect.andThen(write("two.txt", "turn 2\n")),
      );
      const second = yield* turn(2, renames);

      const targets = [{ scope, checkpoint: first.checkpoint }];
      yield* checkpoints.restore({ targets, scopes: [scope], beforeTurn: second });
      const beforeSecond = {
        "app.py": "mine",
        "both.py": "start",
        "first.txt": "mine",
        "lib/a.txt": "turn 1",
        "second.txt": "mine",
      };
      assert.deepEqual(yield* files, beforeSecond);
      // Again, as when the server stopped before it noted the first one.
      yield* checkpoints.restore({ targets, scopes: [scope], beforeTurn: second });
      assert.deepEqual(yield* files, beforeSecond);

      yield* checkpoints.restore({
        targets: [{ scope, checkpoint: start }],
        scopes: [scope],
        beforeTurn: first,
      });
      assert.deepEqual(yield* files, {
        "app.py": "start",
        "both.py": "start",
        "first.txt": "mine",
      });
    }),
  ),
);

it.live("older files stay when a folder came with them, or a rule no longer hides them", () =>
  withWorktree(({ cwd, repoDir, scope, write, files }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outside = `${repoDir}/../outside`;
      yield* fs.makeDirectory(`${outside}/assets/deep`, { recursive: true });
      yield* fs.writeFileString(`${outside}/assets/deep/a.txt`, "mine\n");
      yield* fs.makeDirectory(`${outside}/vendor`);
      yield* fs.writeFileString(`${outside}/vendor/v.txt`, "vendor\n");
      yield* write("lib/a.txt", "a\n");
      yield* write("lib/b.txt", "b\n");
      yield* write(".gitignore", "local.cfg\n");
      yield* write("local.cfg", "mine\n");
      yield* pause;
      const checkpoint = yield* capture(scope, 1);

      yield* fs.rename(`${outside}/assets`, `${cwd}/assets`);
      yield* write(".gitignore", "\n");
      const turnStartedAt = yield* turnStart;
      yield* write("assets/turn.txt", "turn\n");
      yield* fs.rename(`${outside}/vendor`, `${cwd}/vendor`);
      yield* fs.rename(`${cwd}/lib`, `${cwd}/moved`);
      // As an editor saves, which leaves the folder's times as an added file does.
      yield* write("moved/a.tmp", "turn\n");
      yield* fs.rename(`${cwd}/moved/a.tmp`, `${cwd}/moved/a.txt`);

      yield* (yield* CheckpointService.CheckpointServiceV2).restore({
        targets: [{ scope, checkpoint }],
        scopes: [scope],
        beforeTurn: { startedAt: turnStartedAt },
      });
      assert.deepEqual(yield* files, {
        ".gitignore": "",
        "app.py": "start",
        "both.py": "start",
        "assets/deep/a.txt": "mine",
        "lib/a.txt": "a",
        "lib/b.txt": "b",
        "local.cfg": "mine",
      });
    }),
  ),
);

it.live.each(["left", "changed"])(
  "a file stays that the user edited and hid from Git, with the rule %s by the turn",
  (rule) =>
    withWorktree(({ scope, write, files }) =>
      Effect.gen(function* () {
        yield* write("data.txt", "turn 1\n");
        const checkpoint = yield* capture(scope, 1);
        yield* write(".gitignore", "data.txt\n");
        yield* write("data.txt", "mine\n");
        const turnStartedAt = yield* turnStart;
        yield* write("two.txt", "turn\n");
        if (rule === "changed") yield* write(".gitignore", "data.txt\nbuild\n");
        yield* (yield* CheckpointService.CheckpointServiceV2).restore({
          targets: [{ scope, checkpoint }],
          scopes: [scope],
          beforeTurn: { startedAt: turnStartedAt },
        });
        assert.deepEqual(yield* files, {
          ...(rule === "changed" ? {} : { ".gitignore": "data.txt" }),
          "app.py": "start",
          "both.py": "start",
          "data.txt": "mine",
        });
      }),
    ),
);

it.live("a rewind keeps them also when the one before it was cut off", () =>
  withWorktree(({ scope, git, write, files }) =>
    Effect.gen(function* () {
      const checkpoint = yield* capture(scope, 1);
      yield* write("app.py", "earlier\n");
      const earlier = yield* capture(scope, 2);
      yield* git("update-ref", checkpoint.ref.replace(/ordinal\/1$/, "pre-rewind"), earlier.ref);
      yield* write("app.py", "mine\n");
      const turnStartedAt = yield* turnStart;
      yield* write("both.py", "turn\n");
      yield* write("two.txt", "turn\n");
      yield* (yield* CheckpointService.CheckpointServiceV2).restore({
        targets: [{ scope, checkpoint }],
        scopes: [scope],
        beforeTurn: { startedAt: turnStartedAt },
      });
      assert.deepEqual(yield* files, { "app.py": "mine", "both.py": "start" });
      const refs = yield* git("for-each-ref");
      assert.notInclude(refs, "-start");
      assert.notInclude(refs, "pre-rewind");
    }),
  ),
);

it.live("files stay that the turn hid from Git, and what the turn made there goes", () =>
  withWorktree(({ cwd, scope, git, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* write(".gitignore", "cache\n");
      yield* write("cache/old.txt", "cache\n");
      // Hidden before and after, by its own ignore file or as all that a folder holds.
      const unread = [".venv/lib/a.py", ".tool/lib/b.py", "old/cache/c.txt"];
      for (const file of unread) yield* write(file, `unread ${file}\n`);
      yield* write(".venv/.gitignore", "*\n");
      yield* write(".tool/.gitignore", "*\n");
      yield* write("edited/.gitignore", "*.log\n");
      yield* write("named/.gitignore", "*.log\n");
      const checkpoint = yield* capture(scope, 1);
      yield* write("notes.tmp", "mine\n");
      yield* write("data/deep/a.txt", "mine\n");
      yield* fs.symlink("deep/a.txt", `${cwd}/data/link`);
      yield* write("cache/new.txt", "cache\n");
      yield* write("edited/a.txt", "mine\n");
      yield* write("named/a.txt", "mine\n");
      yield* write("own/.gitignore", "*\n!README.md\n");
      yield* write("own/README.md", "mine\n");
      yield* write("own/big.csv", "mine\n");
      const before = yield* changedAt(`${cwd}/notes.tmp`);
      const turnStartedAt = yield* turnStart;
      yield* write(".gitignore", "cache\nnotes.tmp\ndata/\nbuild\n.venv\nnamed/\nown/\n");
      // The turn's own ignore files, new or written over, count for nothing.
      yield* write("data/.gitignore", "*\n!.gitignore\n");
      yield* write("edited/.gitignore", "*\n");
      yield* write("named/.gitignore", "*\n");
      yield* write("data/turn.txt", "turn\n");
      yield* write("build/out.txt", "turn\n");
      yield* (yield* CheckpointService.CheckpointServiceV2).restore({
        targets: [{ scope, checkpoint }],
        scopes: [scope],
        beforeTurn: { startedAt: turnStartedAt },
      });
      assert.equal(yield* fs.readFileString(`${cwd}/.gitignore`), "cache\n");
      assert.equal(yield* fs.readFileString(`${cwd}/notes.tmp`), "mine\n");
      assert.equal(yield* changedAt(`${cwd}/notes.tmp`), before);
      assert.equal(yield* fs.readLink(`${cwd}/data/link`), "deep/a.txt");
      const all = yield* fs.readDirectory(cwd, { recursive: true });
      assert.deepEqual(
        all.filter((file) => /^(notes|data|build|cache|edited|named|own)/.test(file)).toSorted(),
        [
          "cache",
          "cache/new.txt",
          "cache/old.txt",
          "data",
          "data/deep",
          "data/deep/a.txt",
          "data/link",
          "edited",
          "edited/.gitignore",
          "edited/a.txt",
          "named",
          "named/.gitignore",
          "named/a.txt",
          "notes.tmp",
          "own",
          "own/.gitignore",
          "own/README.md",
          "own/big.csv",
        ],
      );
      assert.equal(yield* fs.readFileString(`${cwd}/edited/.gitignore`), "*.log\n");
      assert.equal(yield* fs.readFileString(`${cwd}/named/.gitignore`), "*.log\n");
      // A whole .venv or node_modules is not read into the repository.
      const objects = yield* git("cat-file", "--batch-all-objects", "--batch-check=%(objectname)");
      for (const file of unread) {
        assert.equal(yield* fs.readFileString(`${cwd}/${file}`), `unread ${file}\n`);
        assert.notInclude(objects, (yield* git("hash-object", file)).trim());
      }
      // What the checkpoint's own rules hide is none of the restore's business.
      assert.notInclude(
        yield* git("ls-files", "--cached", "--others", "--exclude-standard"),
        "cache/",
      );
      assert.notInclude(yield* git("for-each-ref"), "-start");
    }),
  ),
);

it.live.each(["beside them", "among them"])(
  "files stay that the turn hid from Git, with more %s than Git may list",
  (where) =>
    withWorktree(({ cwd, scope, write }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* write(".gitignore", "node_modules\n");
        // Together more than ten million characters of paths.
        const deep = Array.from({ length: 4 }, () => "d".repeat(200)).join("/");
        const folder = `${where === "beside them" ? "node_modules" : "mine"}/${deep}`;
        const big = Effect.forEach(
          Array.from({ length: 13_000 }, (_, index) => `${folder}/${index}.js`),
          (file) => write(file, ""),
          { concurrency: 32, discard: true },
        );
        if (where === "beside them") yield* big;
        const checkpoint = yield* capture(scope, 1);
        yield* write("app.py", "mine\n");
        // Names that are patterns, and too many for one command.
        const names = Array.from(
          { length: 60 },
          (_, index) => `:o*d [n] ${index} ${"o".repeat(200)}`,
        );
        for (const name of names) yield* write(`${name}/a.txt`, "mine\n");
        if (where === "among them") yield* big;
        const turnStartedAt = yield* turnStart;
        yield* write(".gitignore", "node_modules\nmine\n:o*\n");
        yield* write("two.txt", "turn\n");
        yield* (yield* CheckpointService.CheckpointServiceV2).restore({
          targets: [{ scope, checkpoint }],
          scopes: [scope],
          beforeTurn: { startedAt: turnStartedAt },
        });
        assert.equal(yield* fs.readFileString(`${cwd}/app.py`), "mine\n");
        // When what is hidden cannot be listed, the rule stays, and with it all that it hides.
        assert.equal(
          yield* fs.readFileString(`${cwd}/.gitignore`),
          `node_modules\n${where === "beside them" ? "" : "mine\n:o*\n"}`,
        );
        const all = yield* fs.readDirectory(cwd);
        assert.notInclude(all, "two.txt");
        assert.sameMembers(
          all.filter((name) => name.startsWith(":")),
          names,
        );
      }),
    ),
);

const startRef = (ordinal: number) =>
  CheckpointService.checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: ordinal }).pipe(
    Effect.map((ref) => `${ref}-start`),
  );

const rewindTo = Effect.fnUntraced(function* (
  scope: ReturnType<typeof makeCheckpointScope>,
  ordinal: number,
  beforeTurn: BeforeTurn,
) {
  const checkpoints = yield* CheckpointService.CheckpointServiceV2;
  const checkpoint = yield* checkpoints.materializeBaselineCheckpoint({
    scope,
    ordinalWithinScope: ordinal,
    nodeId: NodeId.make(`node-${ordinal}`),
    capturedAt: yield* DateTime.now,
  });
  yield* checkpoints.restore({ targets: [{ scope, checkpoint }], scopes: [scope], beforeTurn });
});

it.live("a revert gives back what the user had in a file that the turn changed too", () =>
  withWorktree(({ cwd, scope, git, write, files }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const inFolder = (file: string) => `${cwd}/${file}`;
      const own = {
        "app.py": "mine",
        "both.py": "mine",
        "committed.txt": "mine",
        "deleted.txt": "mine",
        "locked.sh": "mine",
        "moved.txt": "mine",
        "notes.txt": "mine",
        "opened.txt": "mine",
        "renamed over.txt": "mine",
      };
      for (const [file, text] of Object.entries(own)) yield* write(file, `${text}\n`);
      yield* fs.chmod(inFolder("opened.txt"), 0o600);
      const turn = yield* send(scope, 1);

      for (const file of ["both.py", "notes.txt"]) yield* write(file, "mine\nturn\n");
      // Only the rights: the time of the last change is then the turn's, and the text is not.
      yield* fs.chmod(inFolder("locked.sh"), 0o755);
      yield* fs.chmod(inFolder("opened.txt"), 0o644);
      yield* fs.remove(inFolder("deleted.txt"));
      yield* git("mv", "-f", "app.py", "elsewhere.py");
      yield* fs.rename(inFolder("moved.txt"), inFolder("by the turn.txt"));
      yield* write("copy.tmp", "turn\n");
      yield* fs.rename(inFolder("copy.tmp"), inFolder("renamed over.txt"));
      yield* git("add", "committed.txt");
      yield* git("commit", "-m", "turn");
      // As out of an archive, with a time from long before.
      yield* write("unpacked.txt", "turn\n");
      yield* fs.utimes(inFolder("unpacked.txt"), 1_000_000, 1_000_000);

      yield* rewindTo(scope, 0, turn);
      assert.deepEqual(yield* files, own);
    }),
  ),
);

it.live("a revert undoes a checkout that the turn made over what the user did", () =>
  withWorktree(({ cwd, scope, git, write, files }) =>
    Effect.gen(function* () {
      yield* write("app.py", "mine\n");
      yield* (yield* FileSystem.FileSystem).remove(`${cwd}/both.py`);
      const turn = yield* send(scope, 1);
      yield* git("checkout", "--", "app.py", "both.py");
      yield* rewindTo(scope, 0, turn);
      assert.deepEqual(yield* files, { "app.py": "mine" });
    }),
  ),
);

it.live("what the user edits while the turn is still starting stays too", () =>
  withWorktree(({ scope, write, files }) =>
    Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      yield* write("both.py", "mine\n");
      yield* checkpoints.captureBaseline({ scope, ordinalWithinScope: 0, runOrdinal: 1 });
      yield* pause;
      yield* write("app.py", "mine\n");
      const startedAt = yield* turnStart;
      yield* write("both.py", "turn\n");
      yield* rewindTo(scope, 0, { startedAt, runOrdinal: 1 });
      assert.deepEqual(yield* files, { "app.py": "mine", "both.py": "mine" });
    }),
  ),
);

it.live("a revert keeps the user's files in a repository with a submodule", () =>
  withWorktree(({ cwd, repoDir, scope, git, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const library = `${repoDir}/../library`;
      yield* git("init", "-b", "main", library);
      const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
      yield* fs.writeFileString(`${library}/a.txt`, "start\n");
      yield* git("-C", library, "add", ".");
      yield* git("-C", library, ...identity, "commit", "-m", "library");
      const allowed = ["-c", "protocol.file.allow=always"];
      yield* git(...allowed, "submodule", "add", library, "lib");
      yield* git("commit", "-m", "with a library");
      yield* capture(scope, 1);

      yield* send(scope, 2);
      // An unchanged folder is no second snapshot, only a second name for the first.
      const start = yield* startRef(2);
      const checkpoint = start.replace(/2-start$/, "1");
      for (const folder of [".", "lib"]) {
        const [named, taken] = [start, checkpoint].map((ref) =>
          git("-C", folder, "rev-parse", ref),
        );
        assert.equal(yield* named!, yield* taken!);
      }
      yield* capture(scope, 2);
      yield* write("own.txt", "mine\n");
      yield* write("lib/own.txt", "mine\n");
      yield* write("lib/a.txt", "mine\n");
      const turn = yield* send(scope, 3);
      yield* write("lib/a.txt", "turn\n");
      yield* write("lib/turn.txt", "turn\n");
      yield* write("turn.txt", "turn\n");
      yield* rewindTo(scope, 2, turn);
      const text = (file: string) => fs.readFileString(`${cwd}/${file}`);
      assert.equal(yield* text("own.txt"), "mine\n");
      assert.equal(yield* text("lib/own.txt"), "mine\n");
      assert.equal(yield* text("lib/a.txt"), "mine\n");
      assert.isFalse(yield* fs.exists(`${cwd}/turn.txt`));
      assert.isFalse(yield* fs.exists(`${cwd}/lib/turn.txt`));
    }),
  ),
);

it.live("a revert keeps the user's files around and in submodules also without a snapshot", () =>
  withWorktree(({ cwd, repoDir, scope, git, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const [library, inner] = [`${repoDir}/../library`, `${repoDir}/../inner`];
      const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
      const allowed = ["-c", "protocol.file.allow=always"];
      for (const repository of [inner, library]) {
        yield* git("init", "-b", "main", repository);
        yield* fs.writeFileString(`${repository}/a.txt`, "start\n");
        yield* fs.writeFileString(`${repository}/both.txt`, "start\n");
        if (repository === library)
          yield* git("-C", library, ...allowed, "submodule", "add", inner, "inner");
        yield* git("-C", repository, "add", ".");
        yield* git("-C", repository, ...identity, "commit", "-m", "library");
      }
      yield* git(...allowed, "submodule", "add", library, "lib");
      yield* git(...allowed, "submodule", "update", "--init", "--recursive");
      yield* git("commit", "-m", "with a library");
      yield* capture(scope, 1);

      const folders = ["", "lib/", "lib/inner/"];
      for (const folder of folders) {
        yield* write(`${folder}own/new.txt`, "mine\n");
        yield* write(`${folder}${folder === "" ? "app.py" : "a.txt"}`, "mine\n");
      }
      const turn = yield* sendWithoutSnapshot(git, scope, 2);
      for (const folder of folders) {
        yield* write(`${folder}turn.txt`, "turn\n");
        yield* write(`${folder}${folder === "" ? "both.py" : "both.txt"}`, "turn\n");
      }

      yield* rewindTo(scope, 1, turn);
      const text = (file: string) => fs.readFileString(`${cwd}/${file}`);
      for (const folder of folders) {
        assert.equal(yield* text(`${folder}own/new.txt`), "mine\n");
        assert.equal(yield* text(`${folder}${folder === "" ? "app.py" : "a.txt"}`), "mine\n");
        assert.equal(yield* text(`${folder}${folder === "" ? "both.py" : "both.txt"}`), "start\n");
        assert.isFalse(yield* fs.exists(`${cwd}/${folder}turn.txt`));
        assert.notInclude(yield* git("-C", `./${folder}`, "for-each-ref"), "before-turn");
      }
    }),
  ),
);

/** Sends a message that gets no snapshot, as on a machine too busy for it. */
const sendWithoutSnapshot = Effect.fnUntraced(function* (
  git: (...args: ReadonlyArray<string>) => Effect.Effect<string>,
  scope: ReturnType<typeof makeCheckpointScope>,
  ordinal: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const common = (yield* git("rev-parse", "--path-format=absolute", "--git-common-dir")).trim();
  const lock = `${common}/${yield* startRef(ordinal)}.lock`;
  yield* fs.makeDirectory(lock.slice(0, lock.lastIndexOf("/")), { recursive: true });
  yield* fs.writeFileString(lock, "");
  const turn = yield* send(scope, ordinal);
  yield* fs.remove(lock);
  assert.notInclude(yield* git("for-each-ref"), "-start");
  return turn;
});

it.live.each([
  { name: "a checkpoint, with a snapshot of the message's start", at: "its end", found: true },
  { name: "a checkpoint, without one", at: "its end", found: false },
  { name: "a message's start", at: "the start", found: true },
])("a file stays that the user saved while Git read the folder for $name", ({ at, found }) =>
  withWorktree(({ cwd, repoDir, scope, git, write, files }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // Git runs this when it reads the last file, so after it has read the others.
      const save = `${repoDir}/../save.sh`;
      yield* fs.writeFileString(
        save,
        `cat; [ -e "${save}.now" ] || exit 0; echo x >> "${save}.now"; echo "mine, late $(wc -l < "${save}.now")" > notes.txt; sleep 0.05\n`,
      );
      yield* git("config", "filter.save.clean", `sh "${save}"`);
      /** What is on disk afterwards, which the snapshot does not have although its time is later. */
      const saved = Effect.fnUntraced(function* (ref: string) {
        yield* fs.remove(`${save}.now`);
        const late = yield* fs.readFileString(`${cwd}/notes.txt`);
        assert.match(late, /^mine, late/);
        assert.notEqual(yield* git("show", `${ref}:notes.txt`), late);
        const message = yield* git("log", "-1", "--format=%B", ref);
        const capturedAt = Number(/^T3-Captured-At: (\d+)$/m.exec(message)?.[1]);
        assert.isBelow(yield* changedAt(`${cwd}/notes.txt`), capturedAt);
        return late.trim();
      });
      yield* write(".gitattributes", "z.txt filter=save\n");
      yield* write("notes.txt", "turn 1\n");
      yield* write("z.txt", "turn 1\n");
      if (at === "its end") yield* fs.writeFileString(`${save}.now`, "");
      const checkpoint = yield* capture(scope, 1);
      let late = at === "its end" ? yield* saved(checkpoint.ref) : "";
      if (at === "the start") {
        yield* write("z.txt", "mine\n");
        yield* fs.writeFileString(`${save}.now`, "");
      }
      const turn = yield* found ? send(scope, 2) : sendWithoutSnapshot(git, scope, 2);
      if (at === "the start") {
        late = yield* saved(yield* startRef(2));
        assert.isAbove(yield* changedAt(`${cwd}/notes.txt`), turn.startedAt);
      }
      yield* write("two.txt", "turn 2\n");
      yield* rewindTo(scope, 1, turn);
      const after = yield* files;
      assert.equal(after["notes.txt"], late);
      assert.notProperty(after, "two.txt");
    }),
  ),
);

/** A folder with the submodules `lib` and `tööl box`. */
const withLibraries = <A, E, R>(
  use: (at: {
    readonly cwd: string;
    readonly scope: ReturnType<typeof makeCheckpointScope>;
    readonly library: string;
    readonly git: (...args: ReadonlyArray<string>) => Effect.Effect<string>;
    readonly write: (file: string, contents: string) => Effect.Effect<void>;
    readonly text: (file: string) => Effect.Effect<string>;
  }) => Effect.Effect<A, E, R>,
) =>
  withWorktree(({ cwd, repoDir, scope, git, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const library = `${repoDir}/../library`;
      const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
      yield* git("init", "-b", "main", library);
      for (const file of ["a.txt", "both.txt", "locked.txt"]) {
        yield* fs.writeFileString(`${library}/${file}`, "start\n");
      }
      yield* git("-C", library, "add", ".");
      yield* git("-C", library, ...identity, "commit", "-m", "library");
      const add = ["-c", "protocol.file.allow=always", "submodule", "add", library];
      for (const name of ["lib", "tööl box"]) yield* git(...add, name);
      yield* write("apps/web/notes.txt", "start\n");
      yield* git("add", ".");
      yield* git("commit", "-m", "with libraries");
      const text = (file: string) => fs.readFileString(`${cwd}/${file}`).pipe(Effect.orDie);
      yield* use({ cwd, scope, library, git, write, text });
    }),
  );

it.live.each([
  { name: "stay, with their rule", mine: true, found: true },
  {
    name: "stay, with their rule, also without a snapshot of the message",
    mine: true,
    found: false,
  },
  { name: "go, and the rule, when all are the turn's", mine: false, found: true },
])("ignored files from after the turn that ignored them $name", ({ mine, found }) =>
  withWorktree(({ cwd, repoDir, scope, git, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const checkpointId = CheckpointId.make("before-turn-ignored");
      const turnOf = Effect.fnUntraced(function* (work: Effect.Effect<void>) {
        const startedAt = DateTime.makeUnsafe(yield* turnStart);
        yield* work;
        yield* pause;
        const endedAt = yield* DateTime.now;
        yield* pause;
        return { startedAt, endedAt, turn: "started" as const };
      });
      const all = (contents: string, files: ReadonlyArray<string>) =>
        Effect.forEach(files, (file) => write(file, contents), { discard: true });
      const now = Effect.gen(function* () {
        const found: Record<string, string> = {};
        for (const name of yield* fs.readDirectory(cwd, { recursive: true })) {
          if (/^(\.git|app\.py|both\.py)$/.test(name)) continue;
          const { type } = yield* fs.stat(`${cwd}/${name}`);
          if (type === "File") found[name] = yield* fs.readFileString(`${cwd}/${name}`);
        }
        return found;
      });

      if (found) {
        const checkpoints = yield* CheckpointService.CheckpointServiceV2;
        yield* checkpoints.captureBaseline({ scope, ordinalWithinScope: 0, runOrdinal: 1 });
      }
      const first = yield* turnOf(
        Effect.gen(function* () {
          yield* write(".gitignore", "*.log\nnode_modules/\n.secret\n");
          yield* all("turn\n", ["turn.log", "node_modules/a/index.js", "src/turn.log", "one.txt"]);
        }),
      );
      if (mine) {
        yield* write(".secret", "a secret\n");
        yield* fs.chmod(`${cwd}/.secret`, 0o600);
        yield* all("mine\n", ["app.log", "own/deep/mine.log"]);
        // The rule is the user's as well now: it stays as it is, and not one of its versions.
        yield* write(".gitignore", "*.log\nnode_modules/\n.secret\nmine/\n");
      }
      yield* write("seen.txt", "mine\n");
      const second = yield* turnOf(all("turn 2\n", ["second.log", "two.txt"]));
      yield* recordThread({ cwd, repoDir, scope }, checkpointId, first.startedAt, [first, second]);

      const before = yield* now;
      const stays = Object.fromEntries(
        Object.entries(before).filter(([file]) => !/^(one|two|seen)\.txt$/.test(file)),
      );
      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      const rewind = { threadId, providerThreadId, checkpointId, scopeId, restoreFiles: true };
      const secret = () => NodeFSP.stat(`${cwd}/.secret`).then(({ ino, mode }) => [ino, mode]);
      const rights = mine ? yield* Effect.promise(secret) : [];
      for (const time of ["once", "again"]) {
        yield* service.execute(rewind);
        assert.deepEqual(yield* now, mine ? stays : {}, time);
      }
      if (!mine) return;
      assert.deepEqual(yield* Effect.promise(secret), rights);
      // Nor does the next checkpoint take any of it into Git.
      const next = yield* capture(scope, 3);
      const kept = yield* git("ls-tree", "-r", "--name-only", next.ref);
      assert.deepEqual(kept.trim().split("\n"), [".gitignore", "app.py", "both.py"]);
      const objects = yield* git("cat-file", "--batch-all-objects", "--batch-check=%(objectname)");
      assert.notInclude(objects, (yield* git("hash-object", ".secret")).trim());
      assert.notInclude(yield* git("for-each-ref"), "pre-rewind");
    }),
  ),
);

it.live("ignored files stay when a second revert goes further back, and a committed rule", () =>
  withWorktree(({ scope, git, write, files }) =>
    Effect.gen(function* () {
      yield* write(".gitignore", "build\n");
      const one = yield* send(scope, 1);
      yield* write("one.txt", "turn 1\n");
      yield* capture(scope, 1);
      const oneEnds = DateTime.toEpochMillis(yield* DateTime.now);
      const two = yield* send(scope, 2);
      yield* write(".gitignore", "build\n*.log\n");
      yield* git("add", ".gitignore");
      yield* git("commit", "-m", "turn 2");
      yield* write(".gitignore", "build\n*.log\n*.db\n");
      yield* write("two.txt", "turn 2\n");
      yield* write("turn.db", "turn 2\n");
      yield* pause;
      const twoEnds = DateTime.toEpochMillis(yield* DateTime.now);
      yield* pause;
      yield* write("app.log", "mine\n");
      const turns = [
        { from: one.startedAt, to: oneEnds },
        { from: two.startedAt, to: twoEnds },
      ];
      const back = [
        { ordinal: 1, turn: two, has: { "one.txt": "turn 1" } },
        { ordinal: 0, turn: one, has: {} },
        { ordinal: 0, turn: one, has: {} },
      ];
      for (const { ordinal, turn, has } of back) {
        yield* rewindTo(scope, ordinal, { ...turn, turns });
        assert.deepEqual(yield* files, {
          ".gitignore": "build\n*.log\n*.db",
          "app.log": "mine",
          // The turn's own, under the same rules.
          "turn.db": "turn 2",
          "app.py": "start",
          "both.py": "start",
          ...has,
        });
      }
    }),
  ),
);

it.live(
  "a file stays that the user made anew where the turn had taken it away and ignored it",
  () =>
    withWorktree(({ cwd, scope, git, write, files }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* write("config/own.txt", "an example\n");
        yield* write("turn.txt", "start\n");
        const turn = yield* send(scope, 1);
        yield* fs.remove(`${cwd}/config`, { recursive: true });
        yield* write(".gitignore", "config\nturn.txt\n");
        yield* write("turn.txt", "turn\n");
        yield* pause;
        const to = DateTime.toEpochMillis(yield* DateTime.now);
        yield* pause;
        yield* write("config/own.txt", "a secret\n");
        yield* fs.chmod(`${cwd}/config/own.txt`, 0o600);
        const own = Effect.promise(() =>
          NodeFSP.stat(`${cwd}/config/own.txt`).then(({ ino, mode }) => [ino, mode]),
        );
        const before = yield* own;
        for (const time of ["once", "again"]) {
          yield* rewindTo(scope, 0, { ...turn, turns: [{ from: turn.startedAt, to }] });
          assert.deepEqual(
            yield* files,
            {
              ".gitignore": "config\nturn.txt",
              "app.py": "start",
              "both.py": "start",
              "config/own.txt": "a secret",
              "turn.txt": "start",
            },
            time,
          );
        }
        assert.deepEqual(yield* own, before);
        const objects = yield* git(
          "cat-file",
          "--batch-all-objects",
          "--batch-check=%(objectname)",
        );
        assert.notInclude(objects, (yield* git("hash-object", "config/own.txt")).trim());
      }),
    ),
);

it.live("an old folder stays that the user moved in, also when a later turn wrote into it", () =>
  withWorktree(({ cwd, scope, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* write("../elsewhere/old.txt", "mine\n");
      const one = yield* send(scope, 1);
      yield* write(".gitignore", "data/\n");
      yield* write("data/one.txt", "turn 1\n");
      yield* capture(scope, 1);
      const oneEnds = DateTime.toEpochMillis(yield* DateTime.now);
      yield* pause;
      yield* fs.rename(`${cwd}/../elsewhere`, `${cwd}/data/own`);
      const two = yield* send(scope, 2);
      // Both folders then have the time of this turn.
      for (const file of ["data/two.txt", "data/own/two.txt"]) yield* write(file, "turn 2\n");
      yield* pause;
      const twoEnds = DateTime.toEpochMillis(yield* DateTime.now);
      const turns = [
        { from: one.startedAt, to: oneEnds },
        { from: two.startedAt, to: twoEnds },
      ];
      for (const time of ["once", "again"]) {
        yield* rewindTo(scope, 0, { ...one, turns });
        assert.isTrue(yield* fs.exists(`${cwd}/data/own/old.txt`), time);
        assert.equal(yield* fs.readFileString(`${cwd}/.gitignore`), "data/\n");
      }
    }),
  ),
);

it.live.each(["a submodule", "a folder with a new link"])(
  "ignored files stay that the user made after the turn, in %s",
  (where) =>
    withLibraries(({ cwd, scope, git, write }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const folder = where === "a submodule" ? "lib/" : "";
        yield* write("linked/a.txt", "turn 1\n");
        yield* write(".gitignore", "build\n");
        yield* capture(scope, 1);
        if (folder === "") {
          // Ignored, so that no snapshot has the link, and the restore has to take it away.
          const exclude = yield* git("rev-parse", "--git-path", "info/exclude");
          yield* fs.writeFileString(path.resolve(cwd, exclude.trim()), "linked\n");
          yield* fs.remove(`${cwd}/linked`, { recursive: true });
          yield* fs.symlink("lib", `${cwd}/linked`);
        }
        const turn = yield* sendWithoutSnapshot(git, scope, 2);
        yield* write(".gitignore", "build\n*.log\n");
        yield* write("lib/.gitignore", "*.log\n");
        yield* write(`${folder}turn.txt`, "turn\n");
        yield* pause;
        const to = DateTime.toEpochMillis(yield* DateTime.now);
        yield* pause;
        yield* write(`${folder}app.log`, "mine\n");
        const text = (file: string) => fs.readFileString(`${cwd}/${file}`);
        for (const time of ["once", "again"]) {
          yield* rewindTo(scope, 1, { ...turn, turns: [{ from: turn.startedAt, to }] });
          assert.equal(yield* text(`${folder}app.log`), "mine\n", time);
          assert.isFalse(yield* fs.exists(`${cwd}/${folder}turn.txt`));
          assert.equal(yield* text("linked/a.txt"), "turn 1\n");
          // Only where it hides something of the user's.
          assert.equal(yield* text(".gitignore"), folder === "" ? "build\n*.log\n" : "build\n");
          assert.equal(yield* fs.exists(`${cwd}/lib/.gitignore`), folder !== "");
        }
      }),
    ),
);

it.live("an ignore file that the turn took away does not come back over what it would show", () =>
  withWorktree(({ cwd, scope, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* write("logs/.gitignore", "!keep.log\n");
      yield* write("old/.gitignore", "*.tmp\n");
      yield* write("old/a.txt", "a\n");
      const turn = yield* send(scope, 1);
      yield* fs.remove(`${cwd}/logs/.gitignore`);
      yield* fs.remove(`${cwd}/old`, { recursive: true });
      yield* write(".gitignore", "*.log\n");
      yield* pause;
      const to = DateTime.toEpochMillis(yield* DateTime.now);
      yield* pause;
      yield* write("logs/keep.log", "mine\n");
      yield* rewindTo(scope, 0, { ...turn, turns: [{ from: turn.startedAt, to }] });
      assert.equal(yield* fs.readFileString(`${cwd}/logs/keep.log`), "mine\n");
      // With its folder it does.
      assert.equal(yield* fs.readFileString(`${cwd}/old/a.txt`), "a\n");
      assert.equal(yield* fs.readFileString(`${cwd}/old/.gitignore`), "*.tmp\n");
    }),
  ),
);

it.live.each(["", "lib/"])(
  "a clone that the turn added to Git in '%s' does not take the user's edits along",
  (around) =>
    withLibraries(({ cwd, scope, library, git, write, text }) =>
      Effect.gen(function* () {
        yield* capture(scope, 1);
        const both = ["both.py", "lib/both.txt", "tööl box/both.txt"];
        const mine = ["app.py", "lib/a.txt", "lib/locked.txt", "tööl box/a.txt"];
        for (const file of mine) yield* write(file, "mine\n");
        const turn = yield* sendWithoutSnapshot(git, scope, 2);
        for (const file of both) yield* write(file, "turn\n");
        yield* git("clone", library, `${around}vendor/x`);
        yield* git("-C", `./${around}`, "add", "-A");
        // Nobody can read it now, so no snapshot has it.
        yield* Effect.promise(() => NodeFSP.chmod(`${cwd}/lib/locked.txt`, 0o000));
        yield* rewindTo(scope, 1, turn);
        yield* Effect.promise(() => NodeFSP.chmod(`${cwd}/lib/locked.txt`, 0o644));
        for (const file of mine) assert.equal(yield* text(file), "mine\n", file);
        assert.equal(yield* text("both.py"), "start\n");
        // Git lists no submodule beside the clone, so they are left alone, with the turn's edits.
        const inSubmodules = around === "" ? "turn\n" : "start\n";
        assert.equal(yield* text("lib/both.txt"), inSubmodules);
        assert.equal(yield* text("tööl box/both.txt"), inSubmodules);
      }),
    ),
);

it.live.each(["a .gitmodules", "none"])(
  "a worktree of another thread that the turn added to Git is not touched, with %s",
  (names) =>
    withLibraries(({ scope, git, write, text }) =>
      Effect.gen(function* () {
        if (names === "none") {
          yield* git("rm", "-f", "lib", "tööl box");
          yield* git("rm", "-f", ".gitmodules");
        }
        const other = ".agent/worktrees/other";
        yield* git("worktree", "add", "-b", "other", other);
        yield* write(`${other}/both.py`, "theirs\n");
        yield* write(`${other}/new.txt`, "theirs\n");
        yield* git("add", "-A");
        yield* git("commit", "-m", "turn");
        // It shares its refs with the folder around it.
        const { ref } = yield* capture(scope, 1);
        const saved = yield* git("ls-tree", "-r", "--name-only", ref);
        assert.include(saved, other);
        assert.notInclude(saved, "new.txt");
        yield* write("app.py", "mine\n");
        const turn = yield* sendWithoutSnapshot(git, scope, 2);
        yield* write("both.py", "turn\n");
        yield* rewindTo(scope, 1, turn);
        assert.equal(yield* text("app.py"), "mine\n");
        assert.equal(yield* text("both.py"), "start\n");
        assert.equal(yield* text(`${other}/both.py`), "theirs\n");
        assert.equal(yield* text(`${other}/new.txt`), "theirs\n");
      }),
    ),
);

it.live("a rewind does not follow a link to a checkout elsewhere in a submodule's place", () =>
  withLibraries(({ cwd, scope, library, git, write, text }) =>
    Effect.gen(function* () {
      yield* git("clone", library, "../outside");
      const refs = yield* git("-C", "../outside", "for-each-ref");
      yield* Effect.promise(() => NodeFSP.rm(`${cwd}/lib`, { recursive: true }));
      yield* Effect.promise(() => NodeFSP.symlink("../outside", `${cwd}/lib`));
      yield* capture(scope, 1);
      yield* write("app.py", "mine\n");
      const turn = yield* sendWithoutSnapshot(git, scope, 2);
      yield* write("both.py", "turn\n");
      for (const file of ["a.txt", "new.txt"]) yield* write(`../outside/${file}`, "theirs\n");
      yield* rewindTo(scope, 1, turn);
      assert.equal(yield* text("app.py"), "mine\n");
      assert.equal(yield* text("both.py"), "start\n");
      for (const file of ["a.txt", "new.txt"]) {
        assert.equal(yield* text(`../outside/${file}`), "theirs\n");
      }
      assert.equal(yield* git("-C", "../outside", "for-each-ref"), refs);
    }),
  ),
);

it.live("a clone that the turn added elsewhere does not matter to a folder of the repository", () =>
  withLibraries(({ cwd, scope: whole, library, git, write, text }) =>
    Effect.gen(function* () {
      const scope = { ...whole, cwd: `${cwd}/apps/web` };
      yield* capture(scope, 1);
      yield* write("apps/web/notes.txt", "mine\n");
      const turn = yield* sendWithoutSnapshot(git, scope, 2);
      yield* write("apps/web/turn.txt", "turn\n");
      yield* git("clone", library, "lib/vendor/x");
      yield* git("-C", "lib", "add", "-A");
      yield* rewindTo(scope, 1, turn);
      assert.equal(yield* text("apps/web/notes.txt"), "mine\n");
    }),
  ),
);

it.live("a submodule that the turn took out of Git keeps the user's edits", () =>
  withLibraries(({ scope, git, write, text }) =>
    Effect.gen(function* () {
      yield* capture(scope, 1);
      yield* write("lib/a.txt", "mine\n");
      const turn = yield* sendWithoutSnapshot(git, scope, 2);
      yield* write("both.py", "turn\n");
      yield* git("rm", "--cached", "-f", "lib");
      yield* rewindTo(scope, 1, turn);
      assert.equal(yield* text("both.py"), "start\n");
      assert.include(yield* git("ls-files", "--stage", "lib"), "160000");
      assert.equal(yield* text("lib/a.txt"), "mine\n");
    }),
  ),
);

it.live("a submodule that the turn removed comes back with what the user had in it", () =>
  withLibraries(({ cwd, scope, git, write, text }) =>
    Effect.gen(function* () {
      yield* git("config", "submodule.recurse", "true");
      yield* write("lib/a.txt", "mine\n");
      yield* write("lib/new.txt", "mine\n");
      yield* capture(scope, 1);
      yield* write("app.py", "mine\n");
      const turn = yield* sendWithoutSnapshot(git, scope, 2);
      yield* Effect.promise(() => NodeFSP.rm(`${cwd}/lib`, { recursive: true }));
      yield* rewindTo(scope, 1, turn);
      assert.equal(yield* text("app.py"), "mine\n");
      assert.equal(yield* text("lib/a.txt"), "mine\n");
      assert.equal(yield* text("lib/new.txt"), "mine\n");
    }),
  ),
);

it.live.each([
  { name: "adds one", moved: "", recurse: "false" },
  { name: "moves one", moved: "moved", recurse: "false" },
  { name: "moves one and adds another there", moved: "moved", recurse: "true", another: true },
  // Both folders have one Git folder then, which works in the one that came back.
  { name: "moves one, and Git brings it back", moved: "tööl box", recurse: "true" },
])(
  "submodules keep the user's edits when the turn commits that it $name",
  ({ moved, recurse, another }) =>
    withLibraries(({ scope, library, git, write, text }) =>
      Effect.gen(function* () {
        yield* git("config", "submodule.recurse", recurse);
        yield* capture(scope, 1);
        for (const file of ["lib/a.txt", "tööl box/a.txt"]) yield* write(file, "mine\n");
        const turn = yield* sendWithoutSnapshot(git, scope, 2);
        for (const file of ["lib/both.txt", "tööl box/both.txt"]) yield* write(file, "turn\n");
        const add = [
          "-c",
          "protocol.file.allow=always",
          "submodule",
          "add",
          "--name",
          "new",
          library,
        ];
        if (moved !== "") yield* git("mv", "tööl box", "moved");
        if (moved === "") yield* git(...add, "new");
        else if (another) yield* git(...add, "tööl box");
        yield* git("commit", "-m", "turn");
        yield* rewindTo(scope, 1, turn);
        for (const folder of ["lib", moved === "" ? "tööl box" : moved]) {
          assert.equal(yield* text(`${folder}/a.txt`), "mine\n", folder);
          assert.equal(yield* text(`${folder}/both.txt`), "start\n", folder);
          assert.notInclude(yield* git("-C", folder, "for-each-ref"), "before-turn", folder);
        }
      }),
    ),
);

// Both paths have one Git folder, and one path lies in the other or is hidden by a link.
it.live.each([
  { name: "up", from: "deep/core", over: "deep", now: "deep/core", recurse: "true" },
  { name: "up, and stays there", from: "deep/core", over: "deep", now: "deep", recurse: "false" },
  // The old folder holds the moved one, so it is left alone and the edits are in the moved one.
  { name: "down", from: "deep", over: "deep/core", now: "deep/core", recurse: "true" },
  { name: "down, and stays", from: "deep", over: "deep/core", now: "deep/core", recurse: "false" },
  { name: "to a link's place", from: "third/x", over: "link/x", now: "third/x", recurse: "true" },
])("a submodule that the turn moved $name keeps the user's edits", ({ from, over, now, recurse }) =>
  withLibraries(({ cwd, scope, library, git, write, text }) =>
    Effect.gen(function* () {
      yield* git("config", "submodule.recurse", recurse);
      yield* git("-c", "protocol.file.allow=always", "submodule", "add", library, from);
      yield* write(`${from}/core/own.txt`, "start\n");
      yield* Effect.promise(() => NodeFSP.symlink("third", `${cwd}/link`));
      yield* git("add", "-A");
      yield* git("commit", "-m", "with another library");
      yield* capture(scope, 1);
      yield* write(`${from}/a.txt`, "mine\n");
      const turn = yield* sendWithoutSnapshot(git, scope, 2);
      yield* write(`${from}/both.txt`, "turn\n");
      yield* git("mv", from, "tmp");
      if (over === "link/x") yield* git("rm", "link");
      yield* Effect.promise(() => NodeFSP.rm(`${cwd}/deep`, { recursive: true, force: true }));
      const parent = over.includes("/") ? over.slice(0, over.indexOf("/")) : ".";
      yield* Effect.promise(() => NodeFSP.mkdir(`${cwd}/${parent}`, { recursive: true }));
      yield* git("mv", "tmp", over);
      yield* git("commit", "-m", "turn");
      yield* rewindTo(scope, 1, turn);
      assert.equal(yield* text(`${now}/a.txt`), "mine\n");
      assert.equal(yield* text(`${now}/both.txt`), "start\n");
    }),
  ),
);

it.live.each(["taken apart", "moved"])(
  "a submodule in one that was %s keeps the user's edits",
  (what) =>
    withLibraries(({ cwd, scope, library, git, write, text }) =>
      Effect.gen(function* () {
        yield* git("config", "submodule.recurse", "true");
        const inLib = ["-C", "lib", "-c", "user.name=Test", "-c", "user.email=test@example.test"];
        const add = ["-c", "protocol.file.allow=always", "submodule", "add", library, "inner"];
        yield* git(...inLib, ...add);
        yield* git(...inLib, "commit", "-m", "with another one");
        yield* git("commit", "-a", "-m", "with another one");
        yield* capture(scope, 1);
        for (const file of ["app.py", "lib/inner/a.txt"]) yield* write(file, "mine\n");
        const turn = yield* sendWithoutSnapshot(git, scope, 2);
        if (what === "moved") yield* git("mv", "lib", "moved");
        else yield* Effect.promise(() => NodeFSP.rm(`${cwd}/lib/.git`));
        yield* rewindTo(scope, 1, turn);
        assert.equal(yield* text("app.py"), "mine\n");
        assert.equal(yield* text("lib/inner/a.txt"), "mine\n");
      }),
    ),
);

it.live.each(["nothing, in a commit", "files", "a file", "a link"])(
  "a submodule that the turn replaced by %s comes back with what the user had in it",
  (what) =>
    withLibraries(({ cwd, scope, library, git, write, text }) =>
      Effect.gen(function* () {
        yield* git("config", "submodule.recurse", "true");
        yield* git("clone", library, "../outside");
        yield* write("lib/a.txt", "mine\n");
        yield* write("lib/new.txt", "mine\n");
        yield* capture(scope, 1);
        yield* write("app.py", "mine\n");
        const turn = yield* sendWithoutSnapshot(git, scope, 2);
        yield* git("rm", "-f", "lib");
        yield* Effect.promise(() => NodeFSP.rm(`${cwd}/lib`, { recursive: true, force: true }));
        if (what === "a file") {
          yield* write("lib", "turn\n");
        } else if (what === "a link") {
          yield* Effect.promise(() => NodeFSP.symlink("../outside", `${cwd}/lib`));
        } else if (what === "files") {
          for (const file of ["a.txt", "turn.txt"]) yield* write(`lib/${file}`, "turn\n");
        } else yield* git("commit", "-m", "turn");
        yield* rewindTo(scope, 1, turn);
        assert.equal(yield* text("app.py"), "mine\n");
        assert.equal(yield* text("lib/a.txt"), "mine\n");
        assert.equal(yield* text("lib/new.txt"), "mine\n");
        assert.notInclude(yield* git("-C", "lib", "status", "--short"), "turn.txt");
        assert.equal(yield* git("-C", "../outside", "status", "--short"), "");
      }),
    ),
);

it.live("a submodule left alone gets nothing from what an earlier rewind left in it", () =>
  withLibraries(({ cwd, scope, library, git, write, text }) =>
    Effect.gen(function* () {
      yield* git("config", "submodule.recurse", "true");
      const inLib = ["-C", "lib", "-c", "user.name=Test", "-c", "user.email=test@example.test"];
      yield* git(
        ...inLib,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        library,
        "inner",
      );
      yield* git(...inLib, "commit", "-m", "with another one");
      const { ref } = yield* capture(scope, 1);
      const left = ref.replace(/ordinal\/1$/, "pre-rewind-before-turn");
      yield* git(...inLib, "update-ref", left, "HEAD");
      yield* git(...inLib, "reset", "--hard", "HEAD~1");
      yield* Effect.promise(() => NodeFSP.rm(`${cwd}/lib/inner`, { recursive: true, force: true }));
      yield* write("app.py", "mine\n");
      const turn = yield* sendWithoutSnapshot(git, scope, 2);
      yield* write("both.py", "turn\n");
      yield* git("rm", "--cached", "-f", "lib");
      yield* rewindTo(scope, 1, turn);
      assert.equal(yield* text("app.py"), "mine\n");
      assert.equal(yield* text("both.py"), "start\n");
      assert.notInclude(yield* Effect.promise(() => NodeFSP.readdir(`${cwd}/lib`)), "inner");
    }),
  ),
);

it.live("a message after a rewind has a snapshot of its own, and never uses another run's", () =>
  withWorktree(({ cwd, scope, git, write, files }) =>
    Effect.gen(function* () {
      yield* write("app.py", "first\n");
      yield* write("given up.txt", "first\n");
      const first = yield* send(scope, 1);
      yield* write("both.py", "turn\n");
      yield* rewindTo(scope, 0, first);
      yield* write("app.py", "second\n");
      yield* (yield* FileSystem.FileSystem).remove(`${cwd}/given up.txt`);

      // Run 1 is gone, and its checkpoint with it, so run 2 takes its baseline anew.
      const second = yield* send(scope, 2);
      yield* write("app.py", "turn\n");
      yield* rewindTo(scope, 0, second);
      assert.deepEqual(yield* files, { "app.py": "second", "both.py": "start" });

      // As when no snapshot could be taken. Only the first run's still has the file given up.
      yield* git("update-ref", "-d", yield* startRef(2));
      const startedAt = yield* turnStart;
      yield* write("both.py", "turn\n");
      yield* rewindTo(scope, 0, { startedAt, runOrdinal: 2 });
      assert.deepEqual(yield* files, { "app.py": "second", "both.py": "start" });
    }),
  ),
);

it.live("a run that is started again keeps the snapshot of its first start", () =>
  withWorktree(({ scope, write, files }) =>
    Effect.gen(function* () {
      yield* write("app.py", "mine\n");
      const turn = yield* send(scope, 1);
      yield* write("app.py", "turn\n");
      yield* write("two.txt", "turn\n");
      yield* send(scope, 1);
      yield* rewindTo(scope, 0, turn);
      assert.deepEqual(yield* files, { "app.py": "mine", "both.py": "start" });
    }),
  ),
);

it.live("a snapshot that is ready a second after the session is the one restored", () =>
  withWorktree(({ scope, write, files }) =>
    Effect.gen(function* () {
      yield* write("app.py", "mine\n");
      const turn = yield* send(scope, 1, waitFor(1_000));
      yield* write("app.py", "turn\n");
      yield* rewindTo(scope, 0, turn);
      assert.deepEqual(yield* files, { "app.py": "mine", "both.py": "start" });
    }),
  ),
);

it.live("a message goes out without its snapshot when that fails, and older files still stay", () =>
  withWorktree(({ cwd, scope, git, write, files }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* write("app.py", "mine\n");
      yield* write("both.py", "mine\n");
      const common = (yield* git("rev-parse", "--git-common-dir")).trim();
      const lock = `${common.startsWith("/") ? common : `${cwd}/${common}`}/${yield* startRef(1)}.lock`;
      yield* fs.writeFileString(lock, "");
      const turn = yield* send(scope, 1);
      yield* fs.remove(lock);
      assert.notInclude(yield* git("for-each-ref"), "-start");
      yield* write("both.py", "turn\n");
      yield* rewindTo(scope, 0, turn);
      assert.deepEqual(yield* files, { "app.py": "mine", "both.py": "start" });
    }),
  ),
);

it.live("a file that nobody could read at the message stays when the turn opened it", () =>
  withWorktree(({ cwd, scope, write }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const locked = `${cwd}/locked.txt`;
      yield* write("locked.txt", "mine\n");
      yield* write("both.py", "mine\n");
      yield* fs.chmod(locked, 0);
      // Windows and most root users read a file whatever its mode.
      const readable = fs.readFileString(locked).pipe(Effect.as(true));
      if (yield* readable.pipe(Effect.orElseSucceed(() => false))) return;
      const turn = yield* send(scope, 1);
      yield* fs.chmod(locked, 0o644);
      yield* write("locked.txt", "mine\nturn\n");
      yield* write("both.py", "turn\n");
      yield* rewindTo(scope, 0, turn);
      // No snapshot has it without what the turn wrote.
      assert.equal(yield* fs.readFileString(locked), "mine\nturn\n");
      assert.equal(yield* fs.readFileString(`${cwd}/both.py`), "mine\n");
    }),
  ),
);

it.live("a message in a folder that is no repository leaves nothing there", () =>
  withWorktree(({ repoDir, scope }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const cwd = `${repoDir}/../plain`;
      yield* fs.makeDirectory(cwd);
      yield* fs.writeFileString(`${cwd}/notes.txt`, "mine\n");
      yield* checkpoints.captureBaseline({
        scope: { ...scope, cwd },
        ordinalWithinScope: 0,
        runOrdinal: 1,
      });
      assert.deepEqual(yield* fs.readDirectory(cwd), ["notes.txt"]);
    }),
  ),
);
