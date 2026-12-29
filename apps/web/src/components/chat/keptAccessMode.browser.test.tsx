import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import { pickThreadAccessMode } from "~/state/threadAccessMode";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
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

it("does not call a thread supervised whose running turn is not", async () => {
  await page.viewport(1400, 900);
  const thread = {
    ...threadWithHistory("kept-access", 1),
    nextRuntimeMode: "approval-required" as const,
  };
  // Also when it is the default, which hides the control of a thread that has it.
  using _environment = installFakeEnvironment([thread], {
    settings: { defaultRuntimeMode: "approval-required" },
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Supervised from your next message/ }))
    .toBeVisible();
});

it("does not promise a choice for the next message that has not reached the server", async () => {
  await page.viewport(1400, 900);
  const base = threadWithHistory("unsaved-access", 1);
  const thread = {
    ...base,
    runs: [{ ...base.runs[0]!, status: "running" as const, completedAt: null }],
  };
  // The choice leaves the page and nothing comes back.
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: ({ type }) => type === "thread.runtime-mode.set",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  void pickThreadAccessMode(scopeThreadRef(ENVIRONMENT_ID, thread.id), "approval-required");
  await expect
    .element(page.getByRole("button", { name: /Supervised, not saved yet/ }))
    .toBeVisible();
  await vi.waitFor(() =>
    expect(dispatchedCommands().map(({ type }) => type)).toContain("thread.runtime-mode.set"),
  );
  expect(document.body.textContent).not.toContain("from your next message");
});

it("does not promise a pick under way beside an open edit of a queued message", async () => {
  await page.viewport(1400, 900);
  const base = threadWithHistory("access-beside-edit", 1);
  const run = { ...base.runs[0]!, completedAt: null };
  const queued = {
    ...run,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
  };
  const thread = {
    ...base,
    nextRuntimeMode: "approval-required" as const,
    runs: [{ ...run, status: "running" as const }, queued],
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: ({ type }) => type === "thread.runtime-mode.set",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await userEvent.click(page.getByLabelText("Edit queued message"));
  const editor = page.getByTestId("composer-editor");
  await expect.poll(() => editor.element().textContent).toContain("Queued message");
  const supervised = page.getByRole("button", { name: /Supervised/ });
  await expect.element(supervised).toBeVisible();

  // Two picks in a row: the server still has the old Supervised, and the wider one may arrive last.
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  void pickThreadAccessMode(ref, "full-access");
  await expect.element(supervised).not.toBeInTheDocument();
  void pickThreadAccessMode(ref, "approval-required");
  await expect
    .element(page.getByRole("button", { name: /Supervised, not saved yet/ }))
    .toBeVisible();
});

it.each([
  { text: "/goal clear", deliveryIntent: "steer" },
  { text: "Run the tests too", deliveryIntent: undefined },
])("sends $text beside a kept choice as $deliveryIntent", async ({ text, deliveryIntent }) => {
  await page.viewport(1400, 900);
  const base = threadWithHistory(deliveryIntent ? "kept-goal" : "kept-text", 1);
  const thread = {
    ...base,
    nextRuntimeMode: "approval-required" as const,
    runs: [{ ...base.runs[0]!, status: "running" as const, completedAt: null }],
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await cdp().send("Input.insertText", { text });
  await userEvent.keyboard("{Enter}");
  const sent = () => dispatchedCommands().filter(({ type }) => type === "message.dispatch");
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).toMatchObject({ text });
  expect((sent()[0] as { deliveryIntent?: string }).deliveryIntent).toBe(deliveryIntent);
});
