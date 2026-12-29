import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_SERVER_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loads the lazy settings page before the test's own time starts.
import "~/components/settings/SettingsPanels";
import "~/index.css";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver, ENVIRONMENT_ID: here }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const connect: FakeDriver["connect"] = (entry) =>
    entry.target.environmentId === here
      ? fakeDriver.connect(entry)
      : Effect.fail(new ConnectionTransientError({ reason: "network", detail: "No answer." }));
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

async function addComputer(label: string) {
  const environmentId = EnvironmentId.make(`environment-${label}`);
  const connectionId = `bearer:${label}`;
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId, label, connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId,
        label,
        httpBaseUrl: `http://${label}.test`,
        wsBaseUrl: `ws://${label}.test`,
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  return environmentId;
}

/** One that is away, and one that the person has switched off. */
async function addComputers() {
  const stack = new AsyncDisposableStack();
  for (const label of ["laptop", "retired"]) {
    const environmentId = await addComputer(label);
    stack.defer(async () => {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId);
    });
    if (label === "retired") {
      await runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, {
        environmentId,
        enabled: false,
      });
    }
  }
  return stack;
}

const PUBLISHES = { agentActivityPublishing: true, phoneAlertHold: true };

it("names a computer that was away when a setting is saved for all environments", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([]));
  const saved: EnvironmentId[] = [];
  stack.use(
    answerRpc(
      WS_METHODS.serverUpdateSettings,
      ({ patch }: { readonly patch: ServerSettingsPatch }, environmentId) => {
        saved.push(environmentId);
        return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...patch });
      },
    ),
  );
  stack.use(await openApp("/settings/threads"));
  await using _computers = await addComputers();

  const control = page.getByRole("switch", { name: "Resume after usage limits" });
  await control.click();

  await expect.element(page.getByText("Setting saved on some environments")).toBeVisible();
  await expect
    .element(page.getByText(/Could not save on laptop: The environment is not connected\./))
    .toBeVisible();
  expect(page.getByText(/Could not save on retired/).query()).toBeNull();
  expect(saved).toEqual([ENVIRONMENT_ID]);
});

it("names a computer that was away when phone alerts are held", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([], { capabilities: PUBLISHES }));
  const saved: EnvironmentId[] = [];
  stack.use(
    answerRpc(
      WS_METHODS.serverUpdateSettings,
      ({ patch }: { readonly patch: ServerSettingsPatch }, environmentId) => {
        saved.push(environmentId);
        return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...patch });
      },
    ),
  );
  stack.use(await openApp("/settings/general"));
  await using _computers = await addComputers();

  await page
    .getByRole("switch", { name: "Hold phone alerts while you're at your computer" })
    .click();

  await expect.element(page.getByText("Not saved on 1 environment")).toBeVisible();
  await expect.element(page.getByText(/laptop: The environment is not connected\./)).toBeVisible();
  expect(page.getByText(/retired: /).query()).toBeNull();
  expect(saved).toEqual([ENVIRONMENT_ID]);
});
