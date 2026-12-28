import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { installFakeEnvironment, type FakeDriver } from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

const host = vi.hoisted(() => ({ asked: 0, approval: Promise.withResolvers<void>() }));

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const connect: FakeDriver["connect"] = (entry) =>
    Effect.suspend(() => {
      host.asked += 1;
      if (host.asked > 1) {
        return Effect.andThen(
          Effect.promise(() => host.approval.promise),
          fakeDriver.connect(entry),
        );
      }
      return Effect.fail(
        new ConnectionTransientError({
          reason: "approval-pending",
          detail: "Approve this device on Studio. It shows code ABCD-EFGH.",
          verificationCode: "ABCD-EFGH",
        }),
      );
    });
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

it("says on the start page that a computer has to approve this device, until it does", async () => {
  using _environment = installFakeEnvironment([]);
  await using app = await openApp("/");

  const sentence = page.getByText("Approve this device on Studio. It shows code ABCD-EFGH.");
  await expect.element(sentence).toBeVisible();
  // The next attempt runs, and the page used to be empty for as long as one did.
  await vi.waitFor(() => expect(host.asked).toBe(2), { timeout: 8_000 });
  await expect.element(page.getByText("Waiting for approval")).toBeVisible();
  await expect.element(sentence).toBeVisible();

  host.approval.resolve();
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//), {
    timeout: 5_000,
  });
  expect(sentence.query()).toBeNull();
});
