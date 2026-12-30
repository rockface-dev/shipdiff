import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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
import { isModelPickerOpen } from "../../modelPickerVisibility";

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

it("closes the menu on an access pick, from the model picker as from the chip", async () => {
  await page.viewport(1400, 900);
  const history = threadWithHistory("access-pick", 1);
  const running = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [running] };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    // Unanswered, a pick stays on this device; the fake server's thread would not show it.
    holdCommand: ({ type }) => type === "thread.runtime-mode.set",
    settings: { defaultRuntimeMode: "full-access" },
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  // The default mode has no chip: its only control is in the model picker.
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  await userEvent.click(page.getByRole("button", { name: "Permissions: Full access" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Supervised" }));
  await vi.waitFor(() => expect(isModelPickerOpen()).toBe(false));
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();

  await userEvent.click(page.getByRole("button", { name: /^Permissions: Supervised/ }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Full access" }));
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  expect(
    dispatchedCommands().some(({ type }) => /^(thread\.stop|run\.interrupt)$/.test(type)),
  ).toBe(false);
});
