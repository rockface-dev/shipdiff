import { EventId, ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushThreadEvent,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("says before a revert what can go with it, and what can stay", async () => {
  const history = threadWithHistory("revert-says", 1);
  const run = history.runs[0]!;
  const at = run.requestedAt;
  const cwd = "/worktrees/revert-says";
  const thread = {
    ...history,
    worktreePath: cwd,
    providerThreads: [
      {
        id: ProviderThreadId.make("revert-says-provider"),
        driver: "codex",
        providerInstanceId: run.providerInstanceId,
        providerSessionId: "revert-says-session",
        appThreadId: history.id,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
      } as unknown as OrchestrationV2ProviderThread,
    ],
  };
  using _environment = installFakeEnvironment([thread]);
  const answer = Deferred.makeUnsafe<{ readonly taskFolder: Partial<TaskFolder> }>();
  using _taskFolder = answerRpc(WS_METHODS.workspaceTaskFolder, () => Deferred.await(answer));
  const push = (id: string, type: string, payload: unknown) =>
    pushThreadEvent({
      id: EventId.make(`revert-says-${id}`),
      type,
      threadId: thread.id,
      occurredAt: at,
      payload,
    } as never);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("revert-says: question 0").first()).toBeVisible();
  const scope = { id: "revert-says-scope", threadId: thread.id, cwd, runId: null };
  push("scope", "checkpoint-scope.created", { ...scope, kind: "root_run", createdAt: at });
  let captures = 0;
  const capture = (
    ordinal: number,
    note: { startSaved?: true; scopeId?: string; status?: "missing" } = {},
    files: ReadonlyArray<string> = [],
  ) =>
    push(`checkpoint-${captures++}`, "checkpoint.captured", {
      id: `${note.scopeId ?? "revert-says"}-${ordinal}`,
      threadId: thread.id,
      scopeId: scope.id,
      runId: ordinal === 0 ? null : run.id,
      ordinalWithinScope: ordinal,
      appRunOrdinal: ordinal || null,
      status: "ready",
      files: files.map((path) => ({ path, kind: "modified", additions: 1, deletions: 0 })),
      ...note,
      capturedAt: at,
    });
  capture(0);
  capture(1);

  const says = page.getByText(/This time earlier edits can be lost too/);
  const saysIgnore = page.getByText(/An ignore file .* stays if it hides files of yours/);
  const revert = page.getByRole("button", { name: "Revert files too" });
  const ask = async () => {
    await page.getByRole("button", { name: "Edit from here" }).click();
    await expect.element(revert).toBeEnabled();
  };
  const cancel = async () => {
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(revert).not.toBeInTheDocument();
  };
  await ask();
  await expect.element(says).toBeVisible();
  await expect.element(saysIgnore).not.toBeInTheDocument();
  await cancel();

  capture(1, { startSaved: true }, [".gitignore"]);
  await ask();
  await expect.element(saysIgnore).toBeVisible();
  await expect.element(says).not.toBeInTheDocument();
  await cancel();

  // Whether the server takes this repository back as well, it has not answered yet.
  const library = { ...scope, id: "revert-says-library", cwd: `${cwd}/library` };
  push("library", "checkpoint-scope.created", {
    ...library,
    kind: "manual",
    repositoryPath: library.cwd,
    parentScopeId: scope.id,
    createdAt: at,
  });
  capture(0, { scopeId: library.id });
  await ask();
  await expect.element(says).toBeVisible();
  await cancel();

  // Only this repository goes back: the project's own folder has no snapshot.
  Deferred.doneUnsafe(
    answer,
    Effect.succeed({ taskFolder: { root: cwd, projectIsWorktree: false, repositories: [] } }),
  );
  capture(0, { status: "missing" });
  await page.getByRole("button", { name: "Edit from here" }).click();
  await expect.element(page.getByRole("button", { name: "Revert repositories too" })).toBeEnabled();
  await expect.element(says).toBeVisible();
});
