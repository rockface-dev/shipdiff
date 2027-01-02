import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { TerminalMetadataStreamEvent } from "@t3tools/contracts/terminal";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { knownTerminalSessionsAtom } from "~/state/terminalSessions";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

const LINE = /Still running in a terminal, will be stopped: vite/;
const IDLE = "stops-idle";
const FAMILY = "stops-family";
const AGENT = "stops-agent";
const HIDDEN = "stops-hidden";

const terminal = (threadId: string) => ({
  threadId,
  terminalId: "term-1",
  cwd: "/workspace/render",
  worktreePath: null,
  status: "running" as const,
  pid: 123,
  exitCode: null,
  exitSignal: null,
  hasRunningSubprocess: ![IDLE, FAMILY, AGENT, HIDDEN].includes(threadId),
  label: threadId.endsWith("-subagent") ? "node" : "vite",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
// One list for all tests: the app keeps its feed for a while after a test has closed it.
const snapshot: TerminalMetadataStreamEvent = {
  type: "snapshot",
  terminals: [
    "stops-archive",
    "stops-unasked",
    "stops-delete",
    "stops-captain",
    "stops-late",
    IDLE,
    FAMILY,
    AGENT,
    `${FAMILY}-side`,
    `${FAMILY}-subagent`,
    HIDDEN,
    `${HIDDEN}-subagent`,
  ].map(terminal),
};

// The same for the scheduled tasks. The first test has to be the one that opens the page without them.
const tasks = Deferred.makeUnsafe<{ readonly tasks: ReadonlyArray<object> }>();
const tellTasks = () =>
  Deferred.doneUnsafe(
    tasks,
    Effect.succeed({
      tasks: [
        { threadId: "stops-late", title: "Weekly look" },
        { threadId: "stops-taken-over", title: "Nightly look" },
      ],
    }),
  );

/** Opens the app beside a thread whose terminal runs `vite`, or only waits at its prompt. */
async function openBeside(
  name: string,
  nested: ReadonlyArray<FakeThread> = [],
  over: Partial<FakeThread> = {},
) {
  const thread: FakeThread = { ...threadWithHistory(name, 1), ...over };
  const shown = threadWithHistory(`${name}-shown`, 1);
  const cleanup = new AsyncDisposableStack();
  cleanup.use(installFakeEnvironment([thread, shown, ...nested], { acceptCommands: true }));
  cleanup.use(
    answerRpc(WS_METHODS.subscribeTerminalMetadata, () =>
      Stream.concat(Stream.make(snapshot), Stream.never),
    ),
  );
  cleanup.use(
    answerRpc(WS_METHODS.scheduledTasksSubscribe, () =>
      Stream.concat(Stream.fromEffect(Deferred.await(tasks)), Stream.never),
    ),
  );
  await page.viewport(1400, 900);
  const screen = cleanup.use(await openApp(`/${ENVIRONMENT_ID}/${shown.id}`));
  const row = screen.getByText(thread.title).first();
  await expect.element(row).toBeVisible();
  await vi.waitFor(() =>
    expect(appAtomRegistry.get(knownTerminalSessionsAtom(ENVIRONMENT_ID, thread.id))).toHaveLength(
      1,
    ),
  );
  const choose = async (action: string) => {
    await userEvent.click(row, { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: action, exact: true }));
  };
  const archived = () =>
    dispatchedCommands().filter((command) => command.type === "thread.archive").length;
  return { cleanup, choose, archived };
}

const question = page.getByRole("alertdialog");
async function answer(name: "Cancel" | "Confirm") {
  await userEvent.click(question.getByRole("button", { name }));
  await expect.element(question).not.toBeInTheDocument();
}

it("waits before a deletion for the scheduled tasks that a page just opened has not got yet", async () => {
  const { cleanup, choose } = await openBeside("stops-late");
  await using _cleanup = cleanup;
  await choose("Delete…");
  await expect.element(question).not.toBeInTheDocument();
  tellTasks();
  await expect
    .element(question)
    .toMatchTextContent(/Scheduled task that will be deleted: Weekly look/);
  await answer("Cancel");
});

it("asks before an archive that stops a program, and Cancel archives nothing", async () => {
  const { cleanup, choose, archived } = await openBeside("stops-archive");
  await using _cleanup = cleanup;
  await choose("Archive");
  await expect.element(question).toMatchTextContent(/Archive thread/);
  await expect.element(question).toMatchTextContent(LINE);
  await answer("Cancel");
  expect(archived()).toBe(0);
  await choose("Archive");
  await answer("Confirm");
  await vi.waitFor(() => expect(archived()).toBe(1));
});

it("archives without a word when no program runs", async () => {
  const { cleanup, choose, archived } = await openBeside(IDLE);
  await using _cleanup = cleanup;
  await choose("Archive");
  await vi.waitFor(() => expect(archived()).toBe(1));
});

it("archives without a word when terminals close without one", async () => {
  const { cleanup, choose, archived } = await openBeside("stops-unasked");
  await using _cleanup = cleanup;
  await choose("Archive");
  await expect.element(question).toMatchTextContent(LINE);
  await answer("Cancel");
  __setClientSettingsForTests({ ...getClientSettings(), confirmTerminalClose: false });
  await choose("Archive");
  await vi.waitFor(() => expect(archived()).toBe(1));
});

it("names what a side chat runs, which the archive takes along, and not what a subagent runs", async () => {
  const parent = threadWithHistory(FAMILY, 1).id;
  const { cleanup, choose, archived } = await openBeside(FAMILY, [
    { ...threadWithHistory(`${FAMILY}-side`, 1), sideChatOf: parent },
    { ...threadWithHistory(`${FAMILY}-subagent`, 1), providerSubagentOf: parent },
  ]);
  await using _cleanup = cleanup;
  await choose("Archive");
  await expect.element(question).toMatchTextContent(LINE);
  await expect.element(question).not.toMatchTextContent(/node/);
  await answer("Cancel");
  expect(archived()).toBe(0);
});

it("names the program in the one question before a deletion", async () => {
  const { cleanup, choose } = await openBeside("stops-delete");
  await using _cleanup = cleanup;
  await choose("Delete…");
  await expect.element(question).toMatchTextContent(/This permanently clears conversation history/);
  await expect.element(question).toMatchTextContent(LINE);
  await answer("Cancel");
});

it("names before a deletion what runs in an idle subagent that the page's own list leaves out", async () => {
  const parent = threadWithHistory(HIDDEN, 1).id;
  const { cleanup, choose } = await openBeside(HIDDEN, [
    {
      ...threadWithHistory(`${HIDDEN}-subagent`, 1),
      providerSubagentOf: parent,
      olderSettled: true,
    },
  ]);
  await using _cleanup = cleanup;
  await choose("Delete…");
  await expect
    .element(question)
    .toMatchTextContent(/Still running in a terminal, will be stopped: node/);
  await answer("Cancel");
});

it("asks before an archive that may stop what the agent left running", async () => {
  const { cleanup, choose, archived } = await openBeside(AGENT, [], {
    pendingBackgroundTasks: [{ kind: "command", taskId: "task-1", description: "Watch the build" }],
  });
  await using _cleanup = cleanup;
  await choose("Archive");
  await expect
    .element(question)
    .toMatchTextContent(/Still running in the background, may be stopped: Watch the build/);
  await expect.element(question).not.toMatchTextContent(/in a terminal/);
  await answer("Cancel");
  expect(archived()).toBe(0);
});

it("names a captain's taken-over threads and what they take along", async () => {
  const captain = threadWithHistory("stops-captain", 1).id;
  const { cleanup, choose } = await openBeside(
    "stops-captain",
    [
      {
        ...threadWithHistory("stops-taken-over", 1),
        title: "Months of talk",
        takenOverBy: captain,
        olderSettled: true,
      },
    ],
    { captain: true },
  );
  await using _cleanup = cleanup;
  tellTasks();
  await choose("Delete…");
  await expect
    .element(question)
    .toMatchTextContent(/Threads moved to the captain will be deleted too: Months of talk/);
  await expect.element(question).toMatchTextContent(/To keep them, choose "Stop being captain"/);
  await expect
    .element(question)
    .toMatchTextContent(/Scheduled task that will be deleted: Nightly look/);
  await answer("Cancel");
});
