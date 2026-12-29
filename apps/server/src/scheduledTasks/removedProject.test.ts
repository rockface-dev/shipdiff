import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makeScheduledTaskServiceLayer,
  type ScheduledTaskDepsOptions,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const removed = ProjectId.make("project:removed");
const kept = ProjectId.make("project:kept");
const form = {
  id: ScheduledTaskId.make("task:orphaned"),
  title: "Nightly triage",
  prompt: "Triage new issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId: removed,
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
} as const;

const createProject = Effect.fnUntraced(function* (projectId: ProjectId) {
  const fs = yield* FileSystem.FileSystem;
  const projects = yield* ProjectService.ProjectService;
  yield* projects.create({
    commandId: CommandId.make(`create:${projectId}`),
    projectId,
    title: projectId,
    workspaceRoot: yield* fs.makeTempDirectoryScoped({ prefix: "t3-removed-project-" }),
  });
});

const removeProject = Effect.flatMap(ProjectService.ProjectService, (projects) =>
  projects.delete({ commandId: CommandId.make("delete"), projectId: removed, force: true }),
);

const provided = (options: ScheduledTaskDepsOptions = {}) =>
  Effect.provide(makeScheduledTaskServiceLayer(options));

it.effect.each([{ gateScript: undefined }, { gateScript: "exit 0" }])(
  "a task whose project was removed fails once and switches itself off (gate: $gateScript)",
  ({ gateScript }) =>
    Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* createProject(removed);
      yield* service.upsert({ ...form, ...(gateScript === undefined ? {} : { gateScript }) });
      yield* removeProject;
      // Removing the project deletes no task, and until it is due it stands as it was.
      expect((yield* service.list()).tasks[0]?.enabled).toBe(true);

      const failed = yield* service.subscribeList().pipe(
        Stream.map(({ tasks }) => tasks[0]),
        Stream.filter((task) => task?.lastRunStatus === "failed" || task?.lastRunError != null),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* TestClock.adjust("66 seconds");
      expect(Option.getOrThrow(yield* Fiber.join(failed))).toMatchObject({
        lastRunStatus: "failed",
        lastRunError: "Project not found.",
        enabled: false,
        nextRunAt: null,
      });
    }).pipe(
      provided({ processRunner: { run: () => Effect.die("the gate has no folder to run in") } }),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    ),
);

it.effect("a task moved to another project while that run fails stays on", () =>
  Effect.gen(function* () {
    const launching = yield* Deferred.make<void>();
    const moved = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* createProject(removed);
      yield* createProject(kept);
      yield* service.upsert(form);
      yield* removeProject;
      const run = yield* service.runNow({ id: form.id }).pipe(Effect.forkChild);
      yield* Deferred.await(launching);
      yield* service.upsert({ ...form, projectId: kept });
      yield* Deferred.succeed(moved, undefined);
      const { task } = yield* Fiber.join(run);
      expect(task).toMatchObject({ projectId: kept, lastRunStatus: "failed", enabled: true });
      expect(task.nextRunAt).not.toBeNull();
    }).pipe(
      provided({
        decorateLaunch: (real) => ({
          ...real,
          launch: (input) =>
            Deferred.succeed(launching, undefined).pipe(
              Effect.andThen(Deferred.await(moved)),
              Effect.andThen(real.launch(input)),
            ),
        }),
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
