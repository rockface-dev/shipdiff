import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeMessage, messageUpdatedEvent } from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import { sharesLastRunFolder } from "./sharedFolderRun.ts";

const projectId = ProjectId.make("project:shared-folder");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" } as const;
const task = {
  id: ScheduledTaskId.make("task:shared-folder"),
  title: "Tidy up",
  prompt: "Tidy up",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadMode: "new_thread",
  workspaceStrategy: { type: "root" },
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
} as const satisfies ScheduledTaskUpsertInput;

// The agent works in fibers of its own, on the real clock, and no event says that nothing came.
const pause = TestClock.withLive(Effect.sleep("5 millis"));
const until = Effect.fnUntraced(function* <E, R>(
  what: string,
  check: Effect.Effect<boolean, E, R>,
) {
  for (let tries = 0; !(yield* check); tries++) {
    if (tries === 1_500) return yield* Effect.die(`It did not happen: ${what}`);
    yield* pause;
  }
});
// Long enough for a run that should not start to reach the agent.
const settle = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  Effect.forEach(Array.from({ length: 30 }), () => check.pipe(Effect.andThen(pause)), {
    discard: true,
  });

interface Holds {
  /** Waits before a run gets its thread. */
  readonly launch?: Effect.Effect<void>;
  /** Waits before a webhook asks whether others came before it. */
  readonly ask?: Effect.Effect<void>;
}

/** A server on the test's database whose agent works until `endTurn`; `stop` ends it mid-work. */
const startServer = Effect.fnUntraced(function* ({
  launch = Effect.void,
  ask = Effect.void,
}: Holds = {}) {
  const database = yield* SqlClient.SqlClient;
  const sql = new Proxy(database, {
    apply: (_target, self, args) => {
      const query = database as unknown as (
        ...parts: ReadonlyArray<unknown>
      ) => ReturnType<typeof database.unsafe>;
      const statement = Reflect.apply(query, self, args);
      const text = String(args[0]);
      return text.includes("SELECT 1 FROM scheduled_task_webhook_pending") &&
        text.includes("LIMIT 1")
        ? Effect.andThen(ask, statement)
        : statement;
    },
  });
  const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const polls = new Map<string, Effect.Effect<void>>();
  const scope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  const runtime = yield* Layer.buildWithScope(
    Layer.fresh(
      makeScheduledTaskServiceLayer({
        sql,
        decorateLaunch: (real) => ({
          ...real,
          launch: (input) => Effect.andThen(launch, real.launch(input)),
        }),
        adapters: [
          makeCapturingCodexAdapter(captured, {
            response: "done",
            modelSelection,
            holdTurn: Effect.never,
          }),
        ],
        scheduler: {
          register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
            Effect.gen(function* () {
              const context = yield* Effect.context<R>();
              polls.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
            }),
        },
      }),
    ),
    scope,
  );
  const service = Context.get(runtime, ScheduledTaskService.ScheduledTaskService);
  const threads = Context.get(runtime, ThreadManagementService.ThreadManagementService);
  const worker = Context.get(runtime, EffectWorker.OrchestrationEffectWorkerV2);
  const sink = Context.get(runtime, EventSink.EventSinkV2);
  const turns = worker.drain().pipe(Effect.andThen(Ref.get(captured)));
  const current = Effect.map(service.list(), ({ tasks }) => tasks.find(({ id }) => id === task.id));
  return {
    service,
    projects: Context.get(runtime, ProjectService.ProjectService),
    current,
    turns,
    poll: Effect.suspend(() => polls.get("scheduled-tasks")!),
    pollWebhooks: Effect.suspend(() => polls.get("webhook-coalescing")!),
    turnsReach: (count: number) =>
      until(
        `${count} turns`,
        Effect.map(turns, (all) => all.length >= count),
      ),
    threads,
    sink,
    noMoreTurnsThan: Effect.fnUntraced(function* (count: number) {
      yield* settle(turns);
      assert.lengthOf(yield* turns, count);
    }),
    /** The agent has finished in this thread, and the task knows it. */
    endTurn: Effect.fnUntraced(function* (threadId: ThreadId) {
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
      const completedAt = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            id: EventId.make(`ended:${threadId}`),
            type: "run.updated",
            threadId,
            occurredAt: completedAt,
            payload: { ...runs[0]!, status: "completed", completedAt },
          },
        ],
      });
      yield* until(
        "the end is recorded",
        Effect.map(current, (row) => row?.lastRunInProgress !== true),
      );
    }),
    stop: Scope.close(scope, Exit.void),
  };
});

const makeRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const repo = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-shared-" }));
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "schedule@example.test"],
    ["config", "user.name", "Schedule"],
    ["commit", "--allow-empty", "-m", "initial"],
  ]) {
    yield* git.execute({ operation: "schedule-test", cwd: repo, args });
  }
  return repo;
});

const prepare = Effect.fnUntraced(function* (holds: Holds = {}) {
  yield* TestClock.setTime(Date.parse("2026-11-02T07:00:00.000Z"));
  const workspaceRoot = yield* makeRepository;
  const server = yield* startServer(holds);
  yield* server.projects.create({
    commandId: CommandId.make("create:shared-folder"),
    projectId,
    title: "Shared folder",
    workspaceRoot,
  });
  return server;
});

const prepared = prepare();

/** A task for webhooks, and what sends it one. */
const webhookTask = Effect.fnUntraced(function* (
  service: ScheduledTaskService.ScheduledTaskService["Service"],
) {
  const { task: saved } = yield* service.upsert({
    ...task,
    prompt: "Look at {{body.issue}}",
    schedule: { type: "webhook", signature: null },
  });
  const path = saved.webhook!.path;
  const call = (to: typeof service, issue: string) => {
    const bodyText = JSON.stringify({ issue });
    return to.triggerWebhook({
      hookId: saved.id,
      token: path.split("/").at(-1)!,
      method: "POST",
      path,
      query: "",
      headers: {},
      body: new TextEncoder().encode(bodyText),
      bodyText,
    });
  };
  return { saved, call };
});
const waitingDeliveries = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (yield* sql`SELECT 1 FROM scheduled_task_webhook_pending`).length;
});
const waitingReach = (count: number) =>
  until(
    `${count} deliveries wait`,
    Effect.map(waitingDeliveries, (waiting) => waiting === count),
  );

const provided = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  work.pipe(
    Effect.scoped,
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t3-shared-git-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.merge(SqlitePersistence.layerMemory),
      ),
    ),
  );

const SKIPPED = "Skipped a run because the one before it was still working in the same folder.";

it.effect("a run in the project's folder starts only after the one before it has ended", () =>
  provided(
    Effect.gen(function* () {
      const server = yield* prepared;
      yield* server.service.upsert(task);
      yield* server.service.runNow({ id: task.id });
      yield* server.turnsReach(1);

      const refused = yield* Effect.flip(server.service.runNow({ id: task.id }));
      assert.equal(refused.message, "Schedule task is already running.");

      yield* TestClock.adjust("61 seconds");
      yield* server.poll;
      yield* until(
        "the skipped run is told",
        Effect.map(server.current, (row) => row?.lastRunError === SKIPPED),
      );
      yield* server.noMoreTurnsThan(1);
      const skipped = yield* server.current;
      assert.equal(skipped?.lastRunInProgress, true);
      assert.equal(skipped?.nextRunAt, "2026-11-02T07:02:00.000Z");

      yield* server.endTurn((yield* server.turns)[0]!.threadId);
      yield* TestClock.adjust("60 seconds");
      yield* server.poll;
      yield* server.turnsReach(2);
      assert.isNull((yield* server.current)?.lastRunError);
    }),
  ),
);

it.effect("runs that get a worktree each go on side by side", () =>
  provided(
    Effect.gen(function* () {
      const server = yield* prepared;
      yield* server.service.upsert({
        ...task,
        workspaceStrategy: { type: "worktree", baseRef: "main" },
      });
      yield* server.service.runNow({ id: task.id });
      yield* server.turnsReach(1);
      // A run's id holds the time of its start.
      yield* TestClock.adjust("1 second");
      yield* server.service.runNow({ id: task.id });
      yield* server.turnsReach(2);
      const [first, second] = yield* server.turns;
      assert.notEqual(first!.threadId, second!.threadId);
    }),
  ),
);

it.effect("a one-time run waits for the run before it instead of being lost", () =>
  provided(
    Effect.gen(function* () {
      const server = yield* prepared;
      yield* server.service.upsert({
        ...task,
        schedule: { type: "once", runAt: "2026-11-02T07:01:00.000Z" },
      });
      yield* server.service.runNow({ id: task.id });
      yield* server.turnsReach(1);
      yield* TestClock.adjust("61 seconds");
      yield* server.poll;
      yield* server.noMoreTurnsThan(1);
      assert.equal((yield* server.current)?.nextRunAt, "2026-11-02T07:01:00.000Z");

      yield* server.endTurn((yield* server.turns)[0]!.threadId);
      yield* server.poll;
      yield* server.turnsReach(2);
    }),
  ),
);

it.effect("a server that stops in the middle neither forgets the run nor blocks the task", () =>
  provided(
    Effect.gen(function* () {
      const before = yield* prepared;
      yield* before.service.upsert(task);
      yield* before.service.runNow({ id: task.id });
      yield* before.turnsReach(1);
      const { threadId } = (yield* before.turns)[0]!;
      yield* before.stop;

      const after = yield* startServer();
      yield* TestClock.adjust("61 seconds");
      yield* after.poll;
      yield* until(
        "the skipped run is told",
        Effect.map(after.current, (row) => row?.lastRunError === SKIPPED),
      );
      yield* after.noMoreTurnsThan(0);

      yield* after.endTurn(threadId);
      yield* TestClock.adjust("60 seconds");
      yield* after.poll;
      yield* after.turnsReach(1);
    }),
  ),
);

it.effect("webhooks wait for the run before them, in order and over a restart", () =>
  provided(
    Effect.gen(function* () {
      const server = yield* prepared;
      const { saved, call } = yield* webhookTask(server.service);
      for (const issue of ["first-issue", "second-issue", "third-issue"]) {
        assert.equal((yield* call(server.service, issue))._tag, "accepted");
      }
      yield* server.turnsReach(1);
      yield* waitingReach(2);
      yield* server.pollWebhooks;
      yield* server.noMoreTurnsThan(1);
      const { deliveries } = yield* server.service.listWebhookDeliveries({ id: saved.id });
      const detail = yield* server.service.getWebhookDelivery({
        id: saved.id,
        deliveryId: deliveries[0]!.id,
      });
      assert.equal(detail.delivery.error, "Waits for the run before it.");
      const first = (yield* server.turns)[0]!;
      assert.include(first.text, "first-issue");
      yield* server.stop;

      const after = yield* startServer();
      yield* after.pollWebhooks;
      yield* after.noMoreTurnsThan(0);
      yield* after.endTurn(first.threadId);
      yield* after.pollWebhooks;
      yield* after.turnsReach(1);
      yield* after.pollWebhooks;
      yield* after.noMoreTurnsThan(1);
      const second = (yield* after.turns)[0]!;
      assert.include(second.text, "second-issue");
      yield* after.endTurn(second.threadId);
      yield* after.pollWebhooks;
      yield* after.turnsReach(2);
      assert.include((yield* after.turns)[1]!.text, "third-issue");
      yield* waitingReach(0);
    }),
  ),
);

// "Run now" refuses a webhook task, so a run by hand meets a webhook only when the trigger changes.
it.effect("no run by hand gets between a webhook's look at the folder and its start", () =>
  provided(
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      const server = yield* prepare({
        ask: Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(answer))),
      });
      const { call } = yield* webhookTask(server.service);
      yield* call(server.service, "first-issue");
      yield* Deferred.await(asked);
      yield* server.service.upsert(task);
      const refused = yield* Effect.flip(server.service.runNow({ id: task.id }));
      assert.equal(refused.message, "Schedule task is already running.");
      yield* webhookTask(server.service);
      yield* Deferred.succeed(answer, undefined);
      yield* server.turnsReach(1);
      yield* server.noMoreTurnsThan(1);
    }),
  ),
);

it.effect("a webhook waits for a run that just starts, also when no note can be written", () =>
  provided(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const started = yield* Deferred.make<void>();
      const goOn = yield* Deferred.make<void>();
      const server = yield* prepare({
        launch: Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(goOn))),
      });
      yield* server.service.upsert(task);
      yield* Effect.forkScoped(server.service.runNow({ id: task.id }));
      yield* Deferred.await(started);
      const { call } = yield* webhookTask(server.service);
      yield* call(server.service, "first-issue");
      yield* waitingReach(1);
      yield* sql`CREATE TRIGGER no_note BEFORE UPDATE OF error ON scheduled_task_webhook_deliveries
        WHEN NEW.error = 'Waits for the run before it.' BEGIN SELECT RAISE(ABORT, 'no note'); END`;
      yield* server.pollWebhooks;
      yield* server.noMoreTurnsThan(0);
      yield* Deferred.succeed(goOn, undefined);
      yield* server.turnsReach(1);
      yield* server.noMoreTurnsThan(1);

      yield* server.endTurn((yield* server.turns)[0]!.threadId);
      yield* server.pollWebhooks;
      yield* server.turnsReach(2);
      assert.include((yield* server.turns)[1]!.text, "first-issue");
    }),
  ),
);

it.effect("a new webhook does not overtake one that a stop of the server cut off", () =>
  provided(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const server = yield* prepared;
      const { call } = yield* webhookTask(server.service);
      yield* call(server.service, "first-issue");
      yield* server.turnsReach(1);
      yield* call(server.service, "second-issue");
      yield* waitingReach(1);
      yield* server.endTurn((yield* server.turns)[0]!.threadId);
      yield* server.stop;
      // Where the server stands between the mark on the row and the command to start.
      yield* sql`UPDATE scheduled_task_webhook_pending SET state = 'running'`;

      const after = yield* startServer();
      yield* call(after.service, "third-issue");
      yield* waitingReach(2);
      yield* after.noMoreTurnsThan(0);
      yield* after.pollWebhooks;
      yield* after.turnsReach(1);
      assert.include((yield* after.turns)[0]!.text, "second-issue");
    }),
  ),
);

it.effect("agents left in the background hold the folder, and the turn they wake", () =>
  provided(
    Effect.gen(function* () {
      const server = yield* prepared;
      yield* server.service.upsert(task);
      yield* server.service.runNow({ id: task.id });
      yield* server.turnsReach(1);
      const { threadId } = (yield* server.turns)[0]!;
      const { runs, providerThreads } = yield* server.threads.getThreadRecords(threadId, [
        "runs",
        "providerThreads",
      ]);
      const run = runs[0]!;
      const occurredAt = yield* DateTime.now;
      const event = { threadId, occurredAt };
      const agents = (id: string, working: boolean) => ({
        ...event,
        id: EventId.make(`agents:${id}`),
        type: "provider-thread.updated" as const,
        payload: {
          ...providerThreads[0]!,
          pendingBackgroundTasks: working
            ? [{ kind: "subagent" as const, taskId: "agent-1", runId: run.id }]
            : [],
        },
      });
      const woken = {
        ...run,
        id: RunId.make("run:woken"),
        ordinal: run.ordinal + 1,
        status: "running" as const,
      };
      const stillHeld = Effect.gen(function* () {
        yield* settle(server.current);
        assert.equal((yield* server.current)?.lastRunInProgress, true);
        const refused = yield* Effect.flip(server.service.runNow({ id: task.id }));
        assert.equal(refused.message, "Schedule task is already running.");
      });

      yield* server.sink.write({
        events: [
          agents("start", true),
          {
            ...event,
            id: EventId.make("ended:first"),
            type: "run.updated",
            payload: { ...run, status: "completed", completedAt: occurredAt },
          },
        ],
      });
      yield* stillHeld;

      yield* server.sink.write({
        events: [
          { ...event, id: EventId.make("woken"), type: "run.created", payload: woken },
          agents("end", false),
        ],
      });
      yield* stillHeld;

      // The store refuses a piece of the agent's text: every reader of its progress starts over.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TRIGGER refuse_text BEFORE INSERT ON orchestration_v2_projection_messages
        BEGIN SELECT RAISE(ABORT, 'refused'); END`;
      const text = makeMessage(threadId, MessageId.make("message:refused"), occurredAt, {
        runId: woken.id,
        streaming: true,
      });
      yield* server.sink.write({ events: [messageUpdatedEvent("refused", text)] });
      yield* settle(server.current);
      yield* server.sink.flushProviderEvents([threadId]);
      yield* sql`DROP TRIGGER refuse_text`;
      yield* stillHeld;

      yield* server.sink.write({
        events: [
          {
            ...event,
            id: EventId.make("ended:woken"),
            type: "run.updated",
            payload: { ...woken, status: "completed", completedAt: occurredAt },
          },
        ],
      });
      yield* until(
        "the folder is free",
        Effect.map(server.current, (row) => row?.lastRunInProgress !== true),
      );
      yield* TestClock.adjust("1 second");
      yield* server.service.runNow({ id: task.id });
      yield* server.turnsReach(2);
    }),
  ),
);

it.effect("only the folder that the last run has is held", () =>
  provided(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const server = yield* prepared;
      yield* server.service.upsert(task);
      yield* sql`UPDATE scheduled_tasks SET pending_outcome_thread_id = 'thread:last'`;
      const shares = (
        last: { worktreePath: string | null; projectId?: ProjectId } | null,
        strategy: Parameters<typeof sharesLastRunFolder>[3],
      ) =>
        sharesLastRunFolder(
          sql,
          {
            getThreadShell: () =>
              Effect.succeed(
                last === null ? null : ({ projectId, deletedAt: null, ...last } as never),
              ),
          },
          task,
          strategy,
        );
      const root = { type: "root" } as const;
      const fixed = { type: "existing_worktree", worktreePath: "/work/a" } as const;
      assert.isTrue(yield* shares({ worktreePath: null }, root));
      assert.isTrue(yield* shares({ worktreePath: "/work/a/" }, fixed));
      assert.isFalse(yield* shares({ worktreePath: "/work/b" }, fixed));
      assert.isFalse(yield* shares({ worktreePath: null }, fixed));
      assert.isFalse(yield* shares({ worktreePath: "/work/a" }, root));
      assert.isFalse(
        yield* shares({ worktreePath: null, projectId: ProjectId.make("project:other") }, root),
      );
      assert.isFalse(yield* shares({ worktreePath: null }, { type: "worktree", baseRef: "main" }));
      assert.isFalse(yield* shares(null, root));
    }),
  ),
);
