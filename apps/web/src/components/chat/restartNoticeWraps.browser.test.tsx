import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  RESTART_GIVEN_UP_NOTICE,
  RESTART_GOES_ON_NOTICE,
} from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Without it nothing is ever cut off.
import "~/index.css";
// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import {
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

it.each([
  ["goes on by itself", RESTART_GOES_ON_NOTICE, true],
  ["no longer goes on", RESTART_GIVEN_UP_NOTICE, true],
  ["another one", `An agent's own words. ${"They are long. ".repeat(30)}`, false],
])("shows a notice after a restart whole: %s", async (name, message, whole) => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1300, 900);
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => page.viewport(innerWidth, innerHeight));
  const thread = threadWithHistory(`notice-${name.replaceAll(" ", "-")}`, 1);
  const notice = {
    ...thread.items[1]!,
    id: TurnItemId.make(`${thread.id}-notice`),
    type: "system_notice",
    title: "Server restarted",
    message,
    ordinal: 2,
  } as never;
  using _environment = installFakeEnvironment([{ ...thread, items: [...thread.items, notice] }]);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const label = () =>
    app.container.querySelector<HTMLElement>('[data-v2-item-type="system_notice"] p > span');
  await vi.waitFor(() => expect(label()?.textContent).toContain(message.slice(0, 40)));
  await vi.waitFor(() => expect(label()!.clientWidth).toBeGreaterThan(0));
  const { scrollWidth, clientWidth } = label()!;
  expect(scrollWidth <= clientWidth).toBe(whole);
});
