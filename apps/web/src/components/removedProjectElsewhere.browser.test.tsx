import { ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROJECT_THREADS_ELSEWHERE } from "@t3tools/contracts/projectThreadsElsewhere";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { TerminalMetadataStreamEvent } from "@t3tools/contracts/terminal";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { knownTerminalSessionsAtom } from "~/state/terminalSessions";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const SHOP = ProjectId.make("project-shop");
// The page never hears of it: the server leaves an idle subagent out of its list.
const HANDED_OVER = ThreadId.make("handed-over");

const terminals: TerminalMetadataStreamEvent = {
  type: "snapshot",
  terminals: [
    {
      threadId: HANDED_OVER,
      terminalId: "term-1",
      cwd: "/workspace/shop",
      worktreePath: null,
      status: "running",
      pid: 123,
      exitCode: null,
      exitSignal: null,
      hasRunningSubprocess: true,
      label: "vite",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};
const task: ScheduledTask = {
  id: ScheduledTaskId.make("task-1"),
  title: "Check the shop",
  prompt: "Check it.",
  enabled: true,
  schedule: { type: "interval", everyMs: 3_600_000 },
  projectId: SHOP,
  threadId: HANDED_OVER,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: threadWithHistory("task", 0).modelSelection!,
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "agent",
  creationSource: "mcp",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

/** Opens the project settings of a server that may say what it deletes in other projects. */
async function openProjects(answers: boolean, answered: Promise<void> = Promise.resolve()) {
  const cleanup = new AsyncDisposableStack();
  cleanup.use(
    installFakeEnvironment([threadWithHistory("removed-parent", 1)], {
      extraProjects: [{ id: SHOP, title: "shop" }],
      capabilities: { projectThreadsElsewhere: answers },
      settings: {
        projectSettingsOverrides: {
          [SHOP]: {
            worktreeCleanup: {
              mode: "custom",
              rules: {
                worktreeKeepWhen: "tracked-changes",
                worktreeAfterDays: null,
                worktreeSettledAfterDays: null,
                worktreeOnMerge: false,
                worktreeOnDelete: true,
                worktreeUnchanged: false,
              },
            },
          },
        },
      },
    }),
  );
  const asked = vi.fn(() =>
    Effect.promise(async () => {
      await answered;
      return {
        threads: [{ threadId: HANDED_OVER, projectId: SHOP, projectTitle: "shop" }],
      };
    }),
  );
  const removed = vi.fn(() => Effect.succeed({}));
  cleanup.use(answerRpc(PROJECT_THREADS_ELSEWHERE, asked));
  cleanup.use(answerRpc(WS_METHODS.projectsMutate, removed));
  cleanup.use(
    answerRpc(WS_METHODS.subscribeTerminalMetadata, () =>
      Stream.concat(Stream.make(terminals), Stream.never),
    ),
  );
  cleanup.use(
    answerRpc(WS_METHODS.scheduledTasksSubscribe, () =>
      Stream.concat(Stream.make({ tasks: [task] }), Stream.never),
    ),
  );
  await page.viewport(1400, 900);
  cleanup.use(await openApp("/settings/projects"));
  // The page keeps both lists from its start; the question reads what has come by then.
  const tasks = serverEnvironment.scheduledTasksLive({ environmentId: ENVIRONMENT_ID, input: {} });
  await vi.waitFor(() => {
    expect(appAtomRegistry.get(tasks)._tag).toBe("Success");
    expect(
      appAtomRegistry.get(knownTerminalSessionsAtom(ENVIRONMENT_ID, HANDED_OVER)),
    ).toHaveLength(1);
  });
  const remove = page.getByRole("button", { name: "Remove render", exact: true });
  await userEvent.click(remove);
  return { cleanup, remove, asked, removed };
}

const question = page.getByRole("alertdialog");

it("names what goes in another project before a project is removed", async () => {
  const { cleanup, asked, removed } = await openProjects(true);
  await using _cleanup = cleanup;
  for (const line of [
    "Threads its agents started in other projects will be deleted too: 1 (shop)",
    "Unused worktrees of its threads in shop are deleted.",
    "Scheduled task that will be deleted: Check the shop",
    "Still running in a terminal, will be stopped: vite",
  ])
    await expect.element(question).toMatchTextContent(line);
  await expect.element(question).not.toMatchTextContent("not the files on disk");
  expect(asked).toHaveBeenCalledExactlyOnceWith({ projectId: PROJECT_ID }, ENVIRONMENT_ID);

  await userEvent.click(question.getByRole("button", { name: "Confirm" }));
  await vi.waitFor(() => expect(removed).toHaveBeenCalledOnce());
  expect(removed.mock.calls[0]).toMatchObject([
    {
      type: "project.delete",
      projectId: PROJECT_ID,
      force: true,
      expectedThreadIdsElsewhere: [HANDED_OVER],
    },
    ENVIRONMENT_ID,
  ]);
});

it("says so on a server that cannot tell, and promises nothing about files", async () => {
  const { cleanup, asked } = await openProjects(false);
  await using _cleanup = cleanup;
  await expect.element(question).toMatchTextContent(/Remove project "render"/);
  await expect
    .element(question)
    .toMatchTextContent(
      "Threads in other projects may be deleted too. The server's version cannot say which.",
    );
  await expect.element(question).not.toMatchTextContent("not the files on disk");
  expect(asked).not.toHaveBeenCalled();
  await userEvent.click(question.getByRole("button", { name: "Cancel" }));
  await expect.element(question).not.toBeInTheDocument();
});

it("puts the question once when the button is pressed again before the answer", async () => {
  const answer = Promise.withResolvers<void>();
  const { cleanup, remove, asked } = await openProjects(true, answer.promise);
  await using _cleanup = cleanup;
  await userEvent.click(remove);
  answer.resolve();
  await expect.element(question).toMatchTextContent("1 (shop)");
  await userEvent.click(question.getByRole("button", { name: "Cancel" }));
  await expect.element(question).not.toBeInTheDocument();
  expect(asked).toHaveBeenCalledOnce();
});
