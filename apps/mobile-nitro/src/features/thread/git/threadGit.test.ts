// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

const { showAlert, track } = vi.hoisted(() => ({ showAlert: vi.fn(), track: vi.fn() }));

vi.mock("../../../i18n/messages.ts", () => ({ m: String, useMessages: vi.fn() }));
vi.mock("../../../platform/native.ts", () => ({}));
vi.mock("../../../state/forge.ts", () => ({
  commandError: ({ cause }: { cause: Cause.Cause<Error> }) =>
    (Cause.squash(cause) as Error).message,
}));
vi.mock("../../../state/server.ts", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../../state/threadList.ts", () => ({ workspaceConnections: {} }));
vi.mock("../../../state/threads.ts", () => ({}));
vi.mock("../../../state/vcs.ts", () => ({ vcsActionManager: { track }, vcsEnvironment: {} }));
vi.mock("../../../ui/uikit.ts", () => ({ showAlert, showToast: vi.fn() }));

import { pullThreadBranch } from "./threadGit.ts";

it("does not call a Git action failed that got no answer", async () => {
  const target = {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    cwd: "/work",
    workspaceRoot: "/work",
    worktreePath: null,
    branch: "main",
    projectId: "project",
  };
  const message = "The connection dropped before the answer came. Check whether it was done.";
  for (const error of [
    new EnvironmentRpcUnavailableError({ environmentId: "env", message, outcomeUnknown: true }),
    new Error("The remote refused."),
  ]) {
    track.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(error)));
    await pullThreadBranch(target);
  }
  expect(showAlert.mock.calls).toEqual([
    [message, ""],
    ["Git action failed", "The remote refused."],
  ]);
});
