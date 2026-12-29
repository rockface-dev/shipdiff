import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const projectId = ProjectId.make("project:base-notice");

const makeRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const directory = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3-base-notice-" }),
  );
  const repo = `${directory}/repo`;
  yield* fs.makeDirectory(repo);
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "base@example.test"],
    ["config", "user.name", "Base"],
    ["commit", "--allow-empty", "-m", "initial"],
    ["init", "--bare", "-b", "main", `${directory}/remote.git`],
    ["remote", "add", "origin", `${directory}/remote.git`],
    ["push", "origin", "main", "main:release", "main:kept"],
    ["remote", "set-head", "origin", "main"],
    // Merged and deleted on the remote after the task was saved.
    ["push", "origin", ":release"],
  ]) {
    yield* git.execute({ operation: "base-notice-test", cwd: repo, args });
  }
  return repo;
});

/** Runs a task whose threads start from `baseRef`; gives its result and the thread's notices. */
const runFrom = Effect.fnUntraced(function* (baseRef: string) {
  const service = yield* ScheduledTaskService.ScheduledTaskService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const before = new Set(
    (yield* threads.listProjectThreads({ projectId, includeSubagents: false })).map(({ id }) => id),
  );
  const { task } = yield* service.upsert({
    title: `From ${baseRef}`,
    prompt: "Check the branch",
    enabled: true,
    schedule: { type: "interval", everyMs: 3_600_000 },
    projectId,
    workspaceStrategy: { type: "worktree", baseRef, startFromOrigin: true },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  const ran = yield* service.runNow({ id: task.id });
  const listed = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
  const threadId = listed.find(({ id }) => !before.has(id))!.id;
  // The workspace is ready once the run no longer prepares it, so the notice stands by then.
  yield* threads
    .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        ({ event }) => event.type === "run.updated" && event.payload.status !== "preparing",
      ),
      Stream.runHead,
    );
  const { runs, turnItems } = yield* threads.getThreadRecords(threadId, ["runs", "turnItems"]);
  return {
    result: ran.task.lastRunStatus,
    run: runs[0]?.status,
    notices: turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : [])),
  };
});

it.effect("a task whose base branch is gone still runs, and its thread says from where", () =>
  Effect.gen(function* () {
    const repo = yield* makeRepo;
    yield* Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      yield* projects.create({
        commandId: CommandId.make("command:base-notice"),
        projectId,
        title: "Base notice",
        workspaceRoot: repo,
      });
      expect(yield* runFrom("kept")).toEqual({ result: "succeeded", run: "starting", notices: [] });
      expect(yield* runFrom("release")).toEqual({
        result: "succeeded",
        run: "starting",
        notices: [
          "Base branch release was not found in the project folder, so its worktree starts from origin/main.",
        ],
      });
    }).pipe(Effect.provide(makeScheduledTaskServiceLayer({})));
  }).pipe(
    Effect.scoped,
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t3-base-notice-git-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
