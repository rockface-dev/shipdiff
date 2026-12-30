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

const projectId = ProjectId.make("project:submodules");
const threadId = ThreadId.make("thread:submodules");

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const directory = yield* fs.realPath(
    // A new worktree's index is written once more a second later, maybe while this is removed.
    yield* Effect.acquireRelease(fs.makeTempDirectory({ prefix: "t3-submodules-" }), (made) =>
      fs.remove(made, { recursive: true }).pipe(Effect.retry({ times: 20 }), Effect.orDie),
    ),
  );
  const repo = `${directory}/repo`;
  const git = (...args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "submodules-test", cwd: repo, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  yield* fs.makeDirectory(repo);
  yield* git("init", "-b", "main");
  yield* git("config", "user.email", "left@example.test");
  yield* git("config", "user.name", "Left");
  yield* git("commit", "--allow-empty", "-m", "initial");
  return { fs, repo, git };
});

/** The thread once its run has left "preparing". */
const settled = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  yield* threads
    .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        ({ event }) => event.type === "run.updated" && event.payload.status !== "preparing",
      ),
      Stream.runHead,
    );
  return yield* threads.getThreadRecords(threadId, ["runs", "turnItems"]);
});

/** Starts a thread in a new worktree on a branch that the person named. */
const launch = Effect.fnUntraced(function* (repo: string) {
  const projects = yield* ProjectService.ProjectService;
  yield* projects.create({
    commandId: CommandId.make("command:submodules:project"),
    projectId,
    title: "Submodules",
    workspaceRoot: repo,
  });
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  yield* launches.launch({
    commandId: CommandId.make("command:submodules"),
    threadId,
    projectId,
    title: "Submodules",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: { type: "worktree", baseRef: "main", branch: "feature/named" },
    initialMessage: {
      messageId: MessageId.make("message:submodules"),
      text: "Go",
      attachments: [],
    },
    createdBy: "user",
    creationSource: "web",
  });
});

const layerRepo = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t3-submodules-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.live.each([
  { name: "says that a submodule could not be fetched", missing: true },
  { name: "says nothing without a submodule", missing: false },
])("$name", ({ missing }) =>
  Effect.gen(function* () {
    const { fs, repo, git } = yield* fixture;
    if (missing) {
      yield* fs.writeFileString(
        `${repo}/.gitmodules`,
        '[submodule "lib"]\n\tpath = lib\n\turl = /nonexistent/lib.git\n',
      );
      const commit = yield* git("rev-parse", "HEAD");
      yield* git("add", ".gitmodules");
      yield* git("update-index", "--add", "--cacheinfo", `160000,${commit},lib`);
      yield* git("commit", "-m", "add a submodule");
    }
    yield* Effect.gen(function* () {
      yield* launch(repo);
      const { runs, thread, turnItems } = yield* settled;
      expect(runs[0]?.status).toBe("starting");
      expect(
        turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : [])),
      ).toEqual(
        missing
          ? [
              "Not every submodule could be fetched, so some of their folders in this worktree can be empty. To try again, run git submodule update --init there.",
            ]
          : [],
      );
      if (missing) expect(yield* fs.readDirectory(`${thread.worktreePath}/lib`)).toEqual([]);
    }).pipe(Effect.provide(makeScheduledTaskServiceLayer({})));
  }).pipe(Effect.scoped, Effect.provide(layerRepo)),
);
