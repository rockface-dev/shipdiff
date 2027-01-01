import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const projectId = ProjectId.make("project:failed-hook");
const threadId = ThreadId.make("thread:failed-hook");

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const directory = yield* fs.realPath(
    // A new worktree's index is written once more a second later, maybe while this is removed.
    yield* Effect.acquireRelease(fs.makeTempDirectory({ prefix: "t3-failed-hook-" }), (made) =>
      fs.remove(made, { recursive: true }).pipe(Effect.retry({ times: 20 }), Effect.orDie),
    ),
  );
  const repo = `${directory}/repo`;
  const git = (...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "failed-hook-test", cwd: repo, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  yield* fs.makeDirectory(repo);
  yield* git("init", "-b", "main");
  yield* git("config", "user.email", "left@example.test");
  yield* git("config", "user.name", "Left");
  yield* git("commit", "--allow-empty", "-m", "initial");
  const hook = `${repo}/.git/hooks/post-checkout`;
  yield* fs.makeDirectory(`${repo}/.git/hooks`, { recursive: true });
  const setHook = (script: string) =>
    fs.writeFileString(hook, `#!/bin/sh\n${script}\n`).pipe(Effect.andThen(fs.chmod(hook, 0o755)));
  const worktrees = git("worktree", "list", "--porcelain").pipe(
    Effect.map(
      (list) => list.split("\n").filter((line) => line.startsWith("worktree ")).length - 1,
    ),
  );
  return { repo, setHook, worktrees };
});

/** The thread once its run has left "preparing" for the `times`th time. */
const settled = (times: number) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* threads
      .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
      .pipe(
        Stream.filter(
          ({ event }) => event.type === "run.updated" && event.payload.status !== "preparing",
        ),
        Stream.take(times),
        Stream.runDrain,
      );
    return yield* threads.getThreadRecords(threadId, ["runs", "turnItems"]);
  });

/** Starts a thread in a new worktree on a branch that the person named. */
const launch = Effect.fnUntraced(function* (repo: string) {
  const projects = yield* ProjectService.ProjectService;
  yield* projects.create({
    commandId: CommandId.make("command:failed-hook:project"),
    projectId,
    title: "Failed hook",
    workspaceRoot: repo,
  });
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  yield* launches.launch({
    commandId: CommandId.make("command:failed-hook"),
    threadId,
    projectId,
    title: "Failed hook",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: { type: "worktree", baseRef: "main", branch: "feature/named" },
    initialMessage: {
      messageId: MessageId.make("message:failed-hook"),
      text: "Go",
      attachments: [],
    },
    createdBy: "user",
    creationSource: "web",
  });
  return launches;
});

const layerRepo = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t3-failed-hook-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.live("Retry works on the same branch after a failed hook, and leaves one worktree", () =>
  Effect.gen(function* () {
    const { repo, setHook, worktrees } = yield* fixture;
    yield* setHook("exit 1");
    yield* Effect.gen(function* () {
      const launches = yield* launch(repo);
      const failed = yield* settled(1);
      expect(failed.runs[0]?.status).toBe("failed");
      // The retry goes on in it.
      expect(yield* worktrees).toBe(1);

      yield* setHook("exit 0");
      yield* launches.retryPreparation({
        commandId: CommandId.make("command:failed-hook:retry"),
        threadId,
        runId: failed.runs[0]!.id,
      });
      const retried = yield* settled(2);
      expect(retried.runs[0]?.status).toBe("starting");
      expect(retried.thread.branch).toBe("feature/named");
      expect(yield* worktrees).toBe(1);
    }).pipe(Effect.provide(makeScheduledTaskServiceLayer({})));
  }).pipe(Effect.scoped, Effect.provide(layerRepo)),
);
