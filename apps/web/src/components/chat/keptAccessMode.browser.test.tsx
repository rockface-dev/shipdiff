import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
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
