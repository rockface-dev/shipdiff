import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

// The real shell decides, in a real folder.
it.effect.each([
  ["nosuchcmd --x", /^Gate script could not run: .*nosuchcmd.*not found/],
  ["./not-there.sh", /^Gate script could not run: .*not-there\.sh/],
  ["./not-executable.sh", /^Gate script could not run: .*[Pp]ermission denied/],
  [`printf '%05000d' 0 >&2; nosuchcmd`, /^Gate script could not run: exit code 127$/],
  ["exit 1", null],
] as const)("a due task whose gate script is %j", ([gateScript, error]) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gate-answer-" });
    yield* fs.writeFileString(`${folder}/not-executable.sh`, "exit 0\n");
    const processRunner = yield* ProcessRunner.ProcessRunner;
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          commandId: "gate-answer",
          title: "Gate answer",
          prompt: "Review the open pull requests.",
          enabled: true,
          projectId: "project-gate-answer",
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          gateScript,
          workspaceStrategy: { type: "existing_worktree", worktreePath: folder },
          schedule: { type: "interval", everyMs: 60_000 },
        }),
      );
      yield* TestClock.adjust("66 seconds");
      yield* service.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks[0]?.nextRunAt !== task.nextRunAt),
        Stream.runHead,
      );
      const checked = (yield* service.list()).tasks[0];
      if (error === null) {
        expect(checked).toMatchObject({ lastRunStatus: "never", lastRunError: null });
      } else {
        expect(checked?.lastRunStatus).toBe("failed");
        expect(checked?.lastRunError).toMatch(error);
      }
      // It stays switched on, so a repaired script needs no second step.
      expect(checked).toMatchObject({ enabled: true });
    }).pipe(Effect.provide(makeScheduledTaskServiceLayer({ processRunner })));
  }).pipe(
    Effect.scoped,
    Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);
