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

it("the first press of the mouse on Approve counts in a narrow window", async () => {
  const history = threadWithHistory("narrow-approval", 3);
  const run = { ...history.runs.at(-1)!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [...history.runs.slice(0, -1), run] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(500, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  // As after a send: the caret is in the open message field when the approval arrives.
  await userEvent.click(page.getByRole("button", { name: "Expand composer" }));
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();

  const at = thread.items[0]!.updatedAt;
  const requestId = RuntimeRequestId.make("narrow-approval-request");
  const nodeId = NodeId.make("narrow-approval-node");
  const push = (type: string, payload: object) =>
    pushThreadEvent({
      id: EventId.make(`event-${type}`),
      type,
      threadId: thread.id,
      occurredAt: at,
      payload,
    } as never);
  push("runtime-request.updated", {
    id: requestId,
    nodeId,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
    createdAt: at,
    resolvedAt: null,
  });
  push("turn-item.updated", {
    ...thread.items[0]!,
    id: TurnItemId.make("narrow-approval-item"),
    runId: run.id,
    nodeId,
    ordinal: 10,
    status: "waiting",
    completedAt: null,
    type: "approval_request",
    requestId,
    requestKind: "command",
    prompt: "git push",
  });

  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect.element(approve).toBeVisible();
  // A hand takes a moment between press and release.
  await userEvent.click(approve, { delay: 200 });
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "runtime-request.respond", requestId, decision: "accept" }),
    ),
  );
});
