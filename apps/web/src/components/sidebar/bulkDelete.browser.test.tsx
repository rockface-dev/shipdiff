import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { useThreadSelectionStore } from "~/threadSelectionStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const row = (thread: FakeThread) =>
  document.querySelector(
    `[data-thread-item="${scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id))}"]`,
  )!;

it("names the marked threads, the open one too", async () => {
  const [open, second, third] = ["open", "second", "third"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread, FakeThread];
  using _environment = installFakeEnvironment([open, second, third], { acceptCommands: true });
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${open.id}`);
  await vi.waitFor(() => expect(row(third)).not.toBeNull());

  // The open thread is marked with them, which only the names tell.
  await userEvent.click(row(second), { modifiers: ["ControlOrMeta"] });
  await userEvent.click(row(third), { modifiers: ["ControlOrMeta"] });
  await userEvent.click(row(third), { button: "right" });
  await userEvent.click(page.getByText("Delete (3)"));
  const question = page.getByRole("alertdialog");
  await expect.element(question.getByText("Delete 3 threads?")).toBeVisible();
  for (const { title } of [open, second, third]) {
    await expect.element(question.getByText(`“${title}”`, { exact: false })).toBeVisible();
  }
});

/** What a delete asks before it is sent, to stop the thread's session. */
const noSessions = () => Effect.succeed({ providerSessions: [] });

/** Whether the browser would ask before it leaves the page. */
const asksToStay = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
const deletes = () => dispatchedCommands().filter(({ type }) => type === "thread.delete");

it("asks before the page is left while marked threads still wait for their turn", async () => {
  const [open, second, third] = ["stay-open", "stay-second", "stay-third"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread, FakeThread];
  using _environment = installFakeEnvironment([open, second, third], {
    acceptCommands: true,
    holdCommand: ({ type }) => type === "thread.delete",
  });
  using _sessions = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, noSessions);
  useThreadSelectionStore.getState().clearSelection();
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${open.id}`);
  await vi.waitFor(() => expect(row(third)).not.toBeNull());
  await userEvent.click(row(second), { modifiers: ["ControlOrMeta"] });
  await userEvent.click(row(third), { modifiers: ["ControlOrMeta"] });
  await userEvent.click(row(third), { button: "right" });
  await userEvent.click(page.getByText("Delete (3)"));
  expect(asksToStay()).toBe(false);
  await userEvent.click(page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }));

  // The server knows of one alone until it answers: a page that goes now leaves the others.
  for (const sent of [1, 2, 3]) {
    await vi.waitFor(() => expect(deletes()).toHaveLength(sent));
    expect(asksToStay()).toBe(true);
    await rejectPendingCommand("This thread stays.");
  }
  await expect.element(page.getByText("Failed to delete threads").first()).toBeVisible();
  await vi.waitFor(() => expect(asksToStay()).toBe(false));
});
