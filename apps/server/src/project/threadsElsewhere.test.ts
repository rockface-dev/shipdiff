import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import { omitIdleSubagentShells } from "../orchestration-v2/ShellStream.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectService from "./ProjectService.ts";
import { readThreadsElsewhere } from "./threadsElsewhere.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("no agent runs here"),
} as ProviderAdapter.ProviderAdapter["Service"];

const unresolved = {
  repositoryIdentity: null,
  faviconPath: null,
  repositoryIdentityResolved: false,
};
const layerProjects = RuntimeLayer.layerProjectService.pipe(
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () => Effect.succeed(unresolved),
      request: () => Effect.void,
      readRepositoryIdentity: () => Effect.succeed(null),
      getAvailable: () => Effect.succeed(unresolved),
      invalidate: () => Effect.void,
      refreshRepositoryIdentity: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(
    Layer.succeed(WorkspacePaths.WorkspacePaths, {
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
      resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
        Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
    }),
  ),
  Layer.provide(ServerSettings.layerTest()),
);

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "threads-elsewhere" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, settings: { captainsEnabled: true } },
  ),
  layerProjects,
  ThreadCommandExecutor.layer,
).pipe(
  Layer.provideMerge(layerDatabase),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "threads-elsewhere-" })),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(NodeServices.layer),
);

const makeProjects = Effect.fnUntraced(function* <Name extends string>(
  family: string,
  names: ReadonlyArray<Name>,
) {
  const projects = yield* ProjectService.ProjectService;
  const ids = {} as Record<Name, ProjectId>;
  for (const name of names) {
    ids[name] = ProjectId.make(`${family}-${name}`);
    yield* projects.create({
      commandId: CommandId.make(`create:${family}-${name}`),
      projectId: ids[name],
      title: `The ${name}`,
      workspaceRoot: `/srv/person/${family}-${name}`,
    });
  }
  return ids;
});

const isDeleted = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    Effect.map(
      orchestrator.getThreadProjection(threadId),
      ({ thread }) => thread.deletedAt !== null,
    ),
  );

const makeIdleThread = Effect.fnUntraced(function* (threadId: ThreadId, projectId: ProjectId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(threadId),
    threadId,
    projectId,
    title: threadId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});

/** A thread with a turn, in which its agent can hand tasks over. */
const makeWorkingThread = Effect.fnUntraced(function* (threadId: ThreadId, projectId: ProjectId) {
  yield* makeIdleThread(threadId, projectId);
  yield* startTurn(threadId);
});

const startTurn = Effect.fnUntraced(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`start:${threadId}`),
    threadId,
    messageId: MessageId.make(`start:${threadId}`),
    text: "Hand it over.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
});

const handOver = Effect.fnUntraced(function* (from: ThreadId, projectId: ProjectId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const run = (yield* orchestrator.getThreadProjection(from)).runs[0]!;
  const { storedEvents } = yield* orchestrator.dispatch({
    type: "delegated_task.request",
    commandId: CommandId.make(`hand-over:${from}:${projectId}`),
    parentThreadId: from,
    projectId,
    parentRunId: run.id,
    parentNodeId: run.rootNodeId!,
    task: "Work there.",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "agent",
    creationSource: "mcp",
  });
  return storedEvents.find(({ event }) => event.type === "thread.created")!.event.threadId;
});

const remove = Effect.fnUntraced(function* (
  commandId: string,
  projectId: ProjectId,
  counted: ReadonlyArray<ThreadId>,
) {
  const projects = yield* ProjectService.ProjectService;
  return yield* projects.delete({
    commandId: CommandId.make(commandId),
    projectId,
    force: true,
    expectedThreadIdsElsewhere: counted,
  });
});

it.layer(layerTest)("threads in other projects", (it) => {
  it.effect("names the tasks that agents handed over, and refuses a removal that missed one", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { home, away, third } = yield* makeProjects("handed", ["home", "away", "third"]);
      const parentId = ThreadId.make("handed-parent");
      const bystanderId = ThreadId.make("handed-bystander");
      yield* makeWorkingThread(parentId, home);
      yield* makeIdleThread(bystanderId, away);
      const childId = yield* handOver(parentId, away);
      const siblingId = yield* handOver(parentId, third);
      const grandchildId = yield* handOver(childId, third);

      const { threads: elsewhere } = yield* readThreadsElsewhere(sql, home);
      const inThird = { projectId: third, projectTitle: "The third" };
      assert.deepEqual(elsewhere, [
        { threadId: childId, projectId: away, projectTitle: "The away" },
        ...[siblingId, grandchildId].sort().map((threadId) => ({ threadId, ...inThird })),
      ]);
      // Its parent stays, so a removal of the other project takes only what hangs below it there.
      assert.deepEqual(
        (yield* readThreadsElsewhere(sql, away)).threads.map(({ threadId }) => threadId),
        [grandchildId],
      );

      // The one it missed comes after one it counted, and still that one stays as well.
      const missed = [childId, siblingId].sort()[1];
      const counted = elsewhere.map(({ threadId }) => threadId);
      const refused = yield* Effect.flip(
        remove(
          "handed-missed",
          home,
          counted.filter((threadId) => threadId !== missed),
        ),
      );
      assert.equal(refused._tag, "ProjectInvalidError");
      for (const threadId of [parentId, ...counted]) assert.isFalse(yield* isDeleted(threadId));

      yield* remove("handed-counted", home, counted);
      for (const threadId of [parentId, ...counted]) assert.isTrue(yield* isDeleted(threadId));
      assert.isFalse(yield* isDeleted(bystanderId));
    }),
  );

  it.effect("stops at a task handed over after its check, and takes it once it was counted", () =>
    Effect.gen(function* () {
      const { home, away, third } = yield* makeProjects("late", ["home", "away", "third"]);
      const parentId = ThreadId.make("late-parent");
      yield* makeWorkingThread(parentId, home);
      const childId = yield* handOver(parentId, away);

      // The removal has made its check by the time it takes this lock for the parent.
      const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const { withDeletionLock } = threadCommands;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      let lateId = childId;
      const handOverLate = handOver(parentId, third).pipe(
        Effect.tap((threadId) => Effect.sync(() => (lateId = threadId))),
        Effect.orDie,
        Effect.provideService(Orchestrator.OrchestratorV2, orchestrator),
      );
      const handOverFirst: typeof withDeletionLock = (effect) =>
        Effect.andThen(handOverLate, withDeletionLock(effect));
      const turn = vi
        .spyOn(threadCommands, "withDeletionLock")
        .mockImplementationOnce(handOverFirst);
      const refused = yield* Effect.flip(remove("late-missed", home, [childId]));
      turn.mockRestore();
      assert.notEqual(lateId, childId);
      assert.equal(
        refused.message,
        "The project has new threads since removal was confirmed. Review them and try again.",
      );
      assert.isFalse(yield* isDeleted(lateId));
      assert.isFalse(yield* isDeleted(parentId));

      yield* remove("late-counted", home, [childId, lateId]);
      for (const threadId of [parentId, childId, lateId]) assert.isTrue(yield* isDeleted(threadId));
    }),
  );

  it.effect("names exactly the threads that the removal deletes, also those no page holds", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projects = yield* ProjectService.ProjectService;
      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const { home, away } = yield* makeProjects("shapes", ["home", "away"]);
      const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
      const ids: ThreadId[] = [];
      const thread = Effect.fnUntraced(function* (
        name: string,
        projectId: ProjectId,
        parentThreadId: ThreadId | null = null,
        overrides: Partial<OrchestrationV2AppThread> = {},
      ) {
        const id = ThreadId.make(`shapes-${name}`);
        ids.push(id);
        yield* eventSink.write({
          events: [
            threadCreatedEvent(
              `created:${id}`,
              makeThread(id, at, {
                projectId,
                lineage: {
                  parentThreadId,
                  rootThreadId: ThreadId.make("shapes-root"),
                  relationshipToParent: parentThreadId === null ? null : "subagent",
                },
                ...overrides,
              }),
            ),
          ],
        });
        return id;
      });
      const sideChatOf = (parentThreadId: ThreadId) => ({
        lineage: {
          parentThreadId,
          rootThreadId: ThreadId.make("shapes-root"),
          relationshipToParent: "fork" as const,
          sideChat: true,
        },
      });
      const root = yield* thread("root", home);
      const helper = yield* thread("helper", home, root);
      const fromHelper = yield* thread("from-helper", away, helper);
      const archived = yield* thread("archived", home, null, { archivedAt: at });
      const fromArchived = yield* thread("from-archived", away, archived);
      const archivedChild = yield* thread("archived-child", away, root, { archivedAt: at });
      const sideChat = yield* thread("side-chat", home, null, sideChatOf(root));
      const fromSideChat = yield* thread("from-side-chat", away, sideChat);
      // What was moved out of a lost folder stays, and so does all that hangs below it.
      const movedOut = yield* thread("moved-out", away, null, sideChatOf(root));
      yield* thread("from-moved-out", away, movedOut);
      yield* thread("gone-before", away, root, { deletedAt: at });
      yield* thread("bystander", away);

      const { threads: elsewhere } = yield* readThreadsElsewhere(sql, home);
      assert.deepEqual(
        elsewhere.map(({ threadId }) => threadId),
        [archivedChild, fromArchived, fromHelper, fromSideChat],
      );
      // The page cannot count them itself: its list leaves every one of them out.
      const shown = omitIdleSubagentShells((yield* projections.getShellSnapshot({})).threads).map(
        ({ id }) => id,
      );
      for (const { threadId } of elsewhere) assert.notInclude(shown, threadId);

      const live = yield* Effect.filter(ids, (id) => Effect.map(isDeleted(id), (gone) => !gone));
      yield* projects.delete({
        commandId: CommandId.make("shapes-remove"),
        projectId: home,
        force: true,
      });
      const deletedElsewhere: ThreadId[] = [];
      for (const id of live) {
        const { thread } = yield* projections.getThreadProjection(id);
        if (thread.projectId === away && thread.deletedAt !== null) deletedElsewhere.push(id);
      }
      assert.sameMembers(
        deletedElsewhere,
        elsewhere.map(({ threadId }) => threadId),
      );
    }),
  );

  it.effect(
    "tells a person's own threads that a captain took over from what its agents started",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { home, away } = yield* makeProjects("captain", ["home", "away"]);
        const captainId = ThreadId.make("captain-itself");
        yield* makeIdleThread(captainId, home);
        const [beside, months] = ["captain-beside", "captain-months"].map((id) =>
          ThreadId.make(id),
        );
        yield* makeIdleThread(beside!, home);
        yield* makeIdleThread(months!, away);
        yield* orchestrator.dispatch({
          type: "thread.captain.set",
          commandId: CommandId.make("captain-set"),
          threadId: captainId,
          captain: true,
        });
        for (const threadId of [beside!, months!])
          yield* orchestrator.dispatch({
            type: "thread.captain.assign",
            commandId: CommandId.make(`captain-takes:${threadId}`),
            threadId,
            captainThreadId: captainId,
          });
        const there = { projectId: away, projectTitle: "The away" };
        const takenOver = { threadId: months!, ...there, takenOverTitle: months! };
        for (const type of ["thread.archive", "thread.unarchive"] as const) {
          yield* orchestrator.dispatch({
            type,
            commandId: CommandId.make(`captain:${type}`),
            threadId: captainId,
          });
          assert.deepEqual((yield* readThreadsElsewhere(sql, home)).threads, [
            type === "thread.archive" ? { ...takenOver, captainArchived: true } : takenOver,
          ]);
        }
        yield* startTurn(captainId);
        const workerId = yield* handOver(captainId, away);
        // Its agent started this one while the captain took the thread over: it has the old root.
        const late = ThreadId.make("captain-late");
        const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
        const lineage = {
          parentThreadId: months!,
          rootThreadId: months!,
          relationshipToParent: "subagent" as const,
        };
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            threadCreatedEvent(
              "created:captain-late",
              makeThread(late, at, { projectId: away, lineage }),
            ),
          ],
        });

        const { threads, takenOverHere } = yield* readThreadsElsewhere(sql, home);
        assert.sameDeepMembers(
          [...threads],
          [{ threadId: workerId, ...there }, takenOver, { threadId: late, ...there }],
        );
        assert.deepEqual(takenOverHere, [beside!]);

        // The question before the captain's own deletion reads it from the list of its family.
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const family = yield* projections.getShellSnapshot({ familyOf: captainId });
        assert.sameMembers(
          family.threads.filter((thread) => thread.takenOver != null).map(({ id }) => id),
          [beside!, months!],
        );

        // What the question names is what goes.
        yield* remove("captain-remove", home, [workerId, months!, late]);
        for (const threadId of [captainId, beside!, workerId, months!, late])
          assert.isTrue(yield* isDeleted(threadId));
      }),
  );
});
