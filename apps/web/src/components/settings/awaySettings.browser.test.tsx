import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loads the lazy settings page before the test's own time starts.
import "~/components/settings/SettingsPanels";
import "~/index.css";
import { installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

const line = vi.hoisted(() => ({ down: false, cut: () => {} }));

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const gone = () => new ConnectionTransientError({ reason: "network", detail: "No answer." });
  const connect: FakeDriver["connect"] = (entry) =>
    Effect.gen(function* () {
      if (line.down) return yield* gone();
      const lease = yield* fakeDriver.connect(entry);
      const closed = Deferred.makeUnsafe<never, ConnectionTransientError>();
      line.cut = () => {
        line.down = true;
        Deferred.doneUnsafe(closed, Effect.fail(gone()));
      };
      return { ...lease, session: { ...lease.session, closed: Deferred.await(closed) } };
    });
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

it("shows no value for a setting while its computer is away", async () => {
  using _environment = installFakeEnvironment([], {
    settings: { defaultRuntimeMode: "approval-required" },
  });
  await using _app = await openApp("/settings/threads");
  const title = page.getByRole("heading", { name: "Permissions", exact: true });
  await expect.element(title).toBeVisible();
  const row = title.element().closest("[data-slot=settings-row]");
  await vi.waitFor(() => expect(row?.textContent).toContain("Supervised"));
  // A row whose value stands below it.
  const snooze = page.getByRole("heading", { name: "Snooze options", exact: true });
  const snoozeRow = snooze.element().closest("[data-slot=settings-row]");
  const choice = page.getByRole("group", { name: "Snooze option 1", exact: true });
  await expect.element(choice).toBeVisible();
  const sentence = page.getByText(/^Default permissions for new threads\./);
  await expect.element(sentence).toBeVisible();

  line.cut();
  await vi.waitFor(() => expect(row?.textContent).toContain("Unavailable"));
  expect(row?.textContent).not.toContain("Full access");
  expect(snoozeRow?.textContent).toContain("Unavailable");
  await expect.element(choice).not.toBeInTheDocument();
  await expect.element(sentence).not.toBeVisible();

  line.down = false;
  await vi.waitFor(() => expect(row?.textContent).toContain("Supervised"), { timeout: 10_000 });
});
