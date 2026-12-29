import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type GitActionProgressEvent, GitCommandError } from "@t3tools/contracts/git";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { mSource } from "gt-i18n";

import { gitActionDoneTitle } from "./gitActionDone.ts";
import { consumeVcsActionProgress, createVcsActionTransportId } from "./vcsAction.ts";

const target = { environmentId: EnvironmentId.make("environment-1"), cwd: "/repo" };
const transportActionId = createVcsActionTransportId(target, "action");

type Failed = Extract<GitActionProgressEvent, { kind: "action_failed" }>;

it.effect.each<[Pick<Failed, "phase" | "done">, string | null]>([
  [{ phase: "push", done: ["commit"] }, "Committed, but the push failed"],
  [{ phase: "pr", done: ["commit", "push"] }, "Pushed, but the last step failed"],
  [{ phase: "pr", done: ["push"] }, "Pushed, but the last step failed"],
  // An older server does not say what was done.
  [{ phase: "push" }, null],
])("titles a failed action by what it had done: %j", ([failed, title]) =>
  Effect.gen(function* () {
    const refusal = new GitCommandError({
      operation: "push",
      command: "git",
      cwd: target.cwd,
      detail: "The remote has commits this branch doesn't have.",
    });
    const event: GitActionProgressEvent = {
      actionId: transportActionId,
      cwd: target.cwd,
      action: "commit_push_pr",
      kind: "action_failed",
      message: refusal.message,
      ...failed,
    };
    // As the server sends it: the event, then the error itself.
    const error = yield* consumeVcsActionProgress(
      Stream.concat(Stream.succeed(event), Stream.fail(refusal)),
      {
        target,
        transportActionId,
        actionId: "action",
        action: "commit_push_pr",
        onProgress: () => Effect.void,
      },
    ).pipe(Effect.flip);
    expect(error).toBe(refusal);
    expect(gitActionDoneTitle({ cause: Cause.fail(error) }, mSource)).toBe(title);
  }),
);
