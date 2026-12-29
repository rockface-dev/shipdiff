import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy settings page before the test's own time starts.
import "~/components/settings/SettingsPanels";
import "~/index.css";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readEnvironment } from "~/state/environments";
import { installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  // The second computer has a text of its own.
  const connect: FakeDriver["connect"] = (entry) =>
    fakeDriver.connect(entry).pipe(
      Effect.map((lease) => {
        if (entry.target.environmentId !== "environment-laptop") return lease;
        const { initialConfig } = lease.session;
        const own = initialConfig.pipe(
          Effect.map((config) => ({
            ...config,
            settings: { ...config.settings, threadTitleInstructions: "Start with the ticket." },
          })),
        );
        const subscribeServerConfig = () =>
          Stream.fromEffect(Effect.orDie(own)).pipe(
            Stream.map((config) => ({ version: 1 as const, type: "snapshot" as const, config })),
            Stream.concat(Stream.never),
          );
        return {
          ...lease,
          session: { ...lease.session, initialConfig: own, subscribeServerConfig },
        };
      }),
    );
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

async function addLaptop() {
  const environmentId = EnvironmentId.make("environment-laptop");
  const named = { environmentId, label: "laptop", connectionId: "bearer:laptop" };
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget(named),
      profile: new BearerConnectionProfile({
        ...named,
        httpBaseUrl: "http://laptop.test",
        wsBaseUrl: "ws://laptop.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  await vi.waitFor(() =>
    expect(
      readEnvironment(environmentId)?.serverConfig?.settings.threadTitleInstructions,
    ).toBeTruthy(),
  );
  return async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId);
  };
}

async function askToRestore(settings: Record<string, unknown>, laptop = false) {
  const cleanup = new AsyncDisposableStack();
  cleanup.use(installFakeEnvironment([], { settings }));
  cleanup.use(
    await openApp("/settings/general", () => {
      const device = getClientSettings();
      __setClientSettingsForTests({ ...device, wordWrap: !device.wordWrap });
    }),
  );
  if (laptop) cleanup.defer(await addLaptop());
  await userEvent.click(page.getByRole("button", { name: "Restore device defaults" }));
  const question = page.getByRole("alertdialog");
  await expect.element(question).toBeVisible();
  // An open question would lie over the page of the next test.
  cleanup.defer(async () => {
    await userEvent.click(question.getByRole("button", { name: "Cancel" }));
    await expect.element(question).not.toBeInTheDocument();
  });
  return { cleanup, question };
}

it("says what a restore resets for all devices, and that a text goes", async () => {
  const { cleanup, question } = await askToRestore({
    defaultThreadEnvMode: "worktree",
    threadTitleInstructions: "Start with the ticket.",
  });
  await using _cleanup = cleanup;
  await expect.element(question).toMatchTextContent(/Word wrap/);
  await expect
    .element(question)
    .toMatchTextContent(
      /Reset on the connected computers too, for all your devices: New thread mode, Thread title instructions/,
    );
  await expect
    .element(question)
    .toMatchTextContent(/Your text in “Thread title instructions” will be deleted\./);
});

it("names what another connected computer loses, which the page does not show", async () => {
  const { cleanup, question } = await askToRestore({ defaultThreadEnvMode: "worktree" }, true);
  await using _cleanup = cleanup;
  await expect
    .element(question)
    .toMatchTextContent(/for all your devices: New thread mode, Thread title instructions/);
  await expect.element(question).toMatchTextContent(/will be deleted\./);
});

it("says nothing more when only this device's settings change", async () => {
  const { cleanup, question } = await askToRestore({});
  await using _cleanup = cleanup;
  await expect.element(question).toMatchTextContent(/Word wrap/);
  await expect.element(question).not.toMatchTextContent(/connected computers/);
});
