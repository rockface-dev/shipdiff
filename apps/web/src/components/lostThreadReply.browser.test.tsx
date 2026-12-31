import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act } from "../../test/render";
import { useRightPanelStore } from "../rightPanelStore";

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

const rowOf = (thread: FakeThread) =>
  document.querySelector<HTMLElement>(
    `[data-thread-item="${scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id))}"]`,
  )!;

/** Opens a thread's menu in the sidebar and picks from it. */
async function pick(thread: FakeThread, item: RegExp) {
  await vi.waitFor(() => expect(rowOf(thread)).not.toBeNull());
  await userEvent.click(rowOf(thread), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: item }));
}

/** What a delete asks before it is sent, to stop the thread's session. */
const noSessions = () => Effect.succeed({ providerSessions: [] });

/** A connection that drops interrupts the request, whatever the server made of it. */
const dropped = vi.fn((_command: { readonly type: string }) => Effect.interrupt);

it.each([
  {
    item: "Rename",
    type: "thread.metadata.update",
    finish: () => userEvent.keyboard("Another name{Enter}"),
  },
  {
    item: "Delete",
    type: "thread.delete",
    finish: () =>
      userEvent.click(page.getByRole("alertdialog").getByRole("button", { name: "Confirm" })),
  },
])(
  "does not say that $item failed when only its reply was lost",
  async ({ item, type, finish }) => {
    const thread = threadWithHistory(`lost-${item.toLowerCase()}`, 1);
    const open = threadWithHistory(`open-${item.toLowerCase()}`, 1);
    using _environment = installFakeEnvironment([open, thread], { acceptCommands: true });
    using _dispatch = answerRpc(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, dropped);
    using _sessions = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, noSessions);
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${open.id}`);

    await pick(thread, new RegExp(`^${item}`));
    await finish();

    await vi.waitFor(() => expect(dropped.mock.calls.map(([sent]) => sent.type)).toContain(type));
    await expect
      .element(page.getByText("The connection dropped before this finished.").first())
      .toBeVisible();
    // Asked once: such a notice goes by itself after a while.
    expect(page.getByText(/^Failed to /).elements()).toEqual([]);
  },
);

it("does not say that a side chat was not deleted when only the reply was lost", async () => {
  const parent = threadWithHistory("lost-side-parent", 1);
  const side = { ...threadWithHistory("lost-side", 1), sideChatOf: parent.id };
  using _environment = installFakeEnvironment([parent, side], { acceptCommands: true });
  using _dispatch = answerRpc(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, dropped);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  act(() => useRightPanelStore.getState().openThread(parentRef, side.id));

  await page.getByRole("button", { name: "Delete side chat" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();

  await expect
    .element(page.getByText("The connection dropped before this finished.").first())
    .toBeVisible();
  expect(page.getByText("Could not delete the side chat").elements()).toEqual([]);
});
