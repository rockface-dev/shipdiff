import {
  EventId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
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

const threadInRun = (name: string) => {
  const history = threadWithHistory(name, 3);
  const run = { ...history.runs.at(-1)!, status: "running" as const, completedAt: null };
  return { ...history, runs: [...history.runs.slice(0, -1), run] };
};

/** A command that waits for an answer, in the records its thread holds. */
function waitingCommand(thread: FakeThread) {
  const at = thread.items[0]!.updatedAt;
  const id = RuntimeRequestId.make(`${thread.id}-request`);
  const nodeId = NodeId.make(`${thread.id}-node`);
  const request = {
    id,
    nodeId,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command" as const,
    status: "pending" as const,
    responseCapability: {
      type: "live" as const,
      providerSessionId: ProviderSessionId.make("session"),
    },
    createdAt: at,
    resolvedAt: null,
  };
  const item = {
    ...thread.items[0]!,
    id: TurnItemId.make(`${thread.id}-approval`),
    runId: thread.runs.at(-1)!.id,
    nodeId,
    ordinal: 10,
    status: "waiting",
    completedAt: null,
    type: "approval_request",
    requestId: id,
    requestKind: "command",
    prompt: "git push",
  } as FakeThread["items"][number];
  return { request, item };
}

/** Opens a thread in a narrow window, with the caret in the open message field as after a send. */
async function openNarrow(
  threads: readonly [FakeThread, ...FakeThread[]],
  shown = `Answer 2 for ${threads[0].id}.`,
) {
  const cleanup = new AsyncDisposableStack();
  cleanup.use(installFakeEnvironment(threads, { acceptCommands: true }));
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  cleanup.defer(() => page.viewport(viewport.width, viewport.height));
  await page.viewport(500, 800);
  const { id } = threads[0];
  cleanup.use(await openApp(`/${ENVIRONMENT_ID}/${id}`));
  await expect.element(page.getByText(shown)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Expand composer" }));
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  return cleanup;
}

async function pressApproveOnce(requestId: RuntimeRequestId) {
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect.element(approve).toBeVisible();
  // The card can slide into place for the first 200 ms. Nobody presses before it rests.
  let top = Number.NaN;
  await vi.waitFor(
    () => {
      const before = top;
      top = approve.element().getBoundingClientRect().top;
      expect(top).toBe(before);
    },
    { interval: 300, timeout: 5000 },
  );
  // A hand takes a moment between press and release.
  await userEvent.click(approve, { delay: 200 });
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "runtime-request.respond", requestId, decision: "accept" }),
    ),
  );
}

it("the first press of the mouse on Approve counts in a narrow window", async () => {
  const thread = threadInRun("narrow-approval");
  await using _app = await openNarrow([thread]);
  const { request, item } = waitingCommand(thread);
  const push = (type: string, payload: object) =>
    pushThreadEvent({
      id: EventId.make(`event-${type}`),
      type,
      threadId: thread.id,
      occurredAt: request.createdAt,
      payload,
    } as never);
  push("runtime-request.updated", request);
  push("turn-item.updated", item);
  await pressApproveOnce(request.id);
});

// A side chat's request stands in the same card as a subagent's. The fake subagents are the
// provider's own, which ask on their parent thread instead.
it("the first press on Approve in the card of another thread's request counts there too", async () => {
  const parent = threadInRun("narrow-parent");
  const child = { ...threadInRun("narrow-child"), sideChatOf: parent.id };
  const { request, item } = waitingCommand(child);
  const asking: FakeThread = {
    ...child,
    items: [...child.items, item],
    runtimeRequests: [request],
    pendingRuntimeRequest: request,
  };
  await using _app = await openNarrow([parent, asking]);
  await pressApproveOnce(request.id);
});

it("the first press on Approve in a captain's card counts there too", async () => {
  const captain = {
    ...threadInRun("narrow-captain"),
    captain: true as const,
  };
  const child = { ...threadInRun("narrow-taken-over"), takenOverBy: captain.id };
  const { request, item } = waitingCommand(child);
  const asking: FakeThread = {
    ...child,
    items: [...child.items, item],
    runtimeRequests: [request],
    pendingRuntimeRequest: request,
  };
  // A captain's chat leaves out what it said while it worked.
  await using _app = await openNarrow([captain, asking], `${captain.id}: question 2`);
  await pressApproveOnce(request.id);
});
