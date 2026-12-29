// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no time of the last change.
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

      const modelSelection = { instanceId, model: "test" };
      yield* (yield* ProjectStore.ProjectStoreV2).apply({
        sequence: 0,
        eventId: EventId.make("before-turn:project"),
        aggregateKind: "project",
        aggregateId: ProjectId.make("before-turn-project"),
        occurredAt: DateTime.formatIso(startedAt),
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId: ProjectId.make("before-turn-project"),
          title: "Project",
          workspaceRoot: repoDir,
          defaultModelSelection: null,
          scripts: [],
          createdAt: DateTime.formatIso(startedAt),
          updatedAt: DateTime.formatIso(startedAt),
        },
      });
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          threadCreatedEvent(
            "before-turn:thread",
            makeThread(threadId, startedAt, {
              projectId: ProjectId.make("before-turn-project"),
              providerInstanceId: instanceId,
              modelSelection,
              worktreePath: cwd,
              branch: "feature",
              activeProviderThreadId: providerThreadId,
            }),
          ),
          providerThreadUpdatedEvent(
            "before-turn:provider-thread",
            makeProviderThread(threadId, providerThreadId, startedAt, {
              driver,
              providerInstanceId: instanceId,
              providerSessionId: ProviderSessionId.make("before-turn-session"),
              nativeThreadRef: { driver, nativeId: "before-turn-native", strength: "strong" },
            }),
          ),
          checkpointScopeCreatedEvent("before-turn:scope", scope),
          checkpointCapturedEvent(
            "before-turn:checkpoint",
            makeCheckpoint(threadId, scopeId, 0, startedAt, {
              id: checkpointId,
              ref: yield* CheckpointService.checkpointRefForScopeOrdinal({
                scopeId,
                ordinalWithinScope: 0,
              }),
            }),
          ),
          runEvent(
            "before-turn:run",
            "run.created",
            makeRun(threadId, RunId.make("before-turn-run"), startedAt, {
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId,
              activeAttemptId: RunAttemptId.make("before-turn-attempt"),
              ...(turn === "started" ? {} : { status: "failed", startedAt: null }),
            }),
          ),
          {
            id: EventId.make("before-turn:attempt"),
            type: "run-attempt.created",
            threadId,
            runId: RunId.make("before-turn-run"),
            providerInstanceId: instanceId,
            occurredAt: startedAt,
            payload: {
              id: RunAttemptId.make("before-turn-attempt"),
              runId: RunId.make("before-turn-run"),
              attemptOrdinal: 1,
              rootNodeId: NodeId.make("before-turn-node"),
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
      if (turn !== "none") {
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("before-turn:provider-turn"),
              type: "provider-turn.updated",
              threadId,
              providerInstanceId: instanceId,
              occurredAt: startedAt,
              payload: {
                id: ProviderTurnId.make("before-turn-provider-turn"),
                providerThreadId,
                nodeId: NodeId.make("before-turn-node"),
                runAttemptId: RunAttemptId.make("before-turn-attempt"),
                nativeTurnRef: null,
                ordinal: 1,
                status: "completed",
                startedAt,
                completedAt: startedAt,
              },
            },
          ],
        });
      }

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
        // Also when what is hidden cannot be listed, and goes as it did before.
        assert.equal(yield* fs.readFileString(`${cwd}/app.py`), "mine\n");
        assert.equal(yield* fs.readFileString(`${cwd}/.gitignore`), "node_modules\n");
        const all = yield* fs.readDirectory(cwd);
        assert.notInclude(all, "two.txt");
        assert.sameMembers(
          all.filter((name) => name.startsWith(":")),
          where === "beside them" ? names : [],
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
      // As on a machine too busy for it.
      const common = (yield* git("rev-parse", "--path-format=absolute", "--git-common-dir")).trim();
      const lock = `${common}/${yield* startRef(2)}.lock`;
      yield* fs.makeDirectory(lock.slice(0, lock.lastIndexOf("/")), { recursive: true });
      yield* fs.writeFileString(lock, "");
      const turn = yield* send(scope, 2);
      yield* fs.remove(lock);
      assert.notInclude(yield* git("for-each-ref"), "-start");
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
