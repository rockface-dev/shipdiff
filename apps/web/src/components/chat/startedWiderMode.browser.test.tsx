import { EventId, NodeId, ProviderThreadId, RunAttemptId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushThreadEvent,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

/** An attempt at the run of one of the thread's turns, waiting or started after so many minutes. */
function pushAttempt(thread: FakeThread, turn: number, minutes: number | null, mode?: RuntimeMode) {
  const run = thread.runs[turn]!;
  const startedAt = minutes === null ? null : DateTime.add(run.requestedAt, { minutes });
  pushThreadEvent({
    id: EventId.make(`event-${turn}-${minutes}-${mode}`),
    type: "run-attempt.updated",
    threadId: thread.id,
    occurredAt: run.requestedAt,
    payload: {
      id: RunAttemptId.make(`attempt-${turn}`),
      runId: run.id,
      attemptOrdinal: 1,
      rootNodeId: NodeId.make("node"),
      providerInstanceId: run.providerInstanceId,
      providerThreadId: ProviderThreadId.make("provider-thread"),
      providerTurnId: null,
      reason: "initial",
      status: startedAt === null ? "pending" : "completed",
      startedAt,
      completedAt: startedAt,
      ...(mode && { startedModes: { runtimeMode: mode, interactionMode: "default" } }),
    },
  } as never);
}

/** The thread's own mode is the strict one by now. */
const strictThread = (name: string): FakeThread => ({
  ...threadWithHistory(name, 2),
  nextRuntimeMode: "approval-required",
});
const said = page.getByText("Full access", { exact: true });

it("names the mode a message ran in while the thread's own is stricter by now", async () => {
  const thread = strictThread("ran-wider");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 1 for ${thread.id}.`)).toBeVisible();
  expect(said.query()).toBeNull();

  pushAttempt(thread, 1, 0, "full-access");
  await expect.element(said).toBeVisible();
  pushAttempt(thread, 1, 0, "approval-required");
  await expect.element(said).not.toBeInTheDocument();
});

it("goes on naming it while another message waits behind that one", async () => {
  const thread = strictThread("ran-wider-waiting");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 1 for ${thread.id}.`)).toBeVisible();
  // The server makes the attempt together with the waiting message.
  pushAttempt(thread, 1, null);
  pushAttempt(thread, 0, 0, "full-access");
  await expect.element(said).toBeVisible();
});

it("names the mode of the message that started last, not of the one queued last", async () => {
  const thread = strictThread("ran-wider-reordered");
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 1 for ${thread.id}.`)).toBeVisible();
  pushAttempt(thread, 1, 0, "full-access");
  await expect.element(said).toBeVisible();
  // The message before it was moved behind it, and starts in the strict mode.
  pushAttempt(thread, 0, 1, "approval-required");
  await expect.element(said).not.toBeInTheDocument();
  // Taken back, it is no message of the thread any more.
  const run = { ...thread.runs[0]!, status: "rolled_back" as const };
  pushThreadEvent({
    id: EventId.make("event-taken-back"),
    type: "run.updated",
    threadId: thread.id,
    occurredAt: run.requestedAt,
    payload: run,
  } as never);
  await expect.element(said).toBeVisible();
});
