import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { ManagedRelay, setManagedRelaySession } from "@t3tools/client-runtime/relay";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { runtime } from "~/lib/runtime";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironments } from "~/state/environments";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { CloudEnvironmentConnectRows } from "./CloudEnvironmentConnectList";

const harness = vi.hoisted(() => ({
  /** How an attempt to reach a computer ends; one that is not here connects. */
  attempts: new Map<string, Promise<unknown>>(),
}));

// Only the relay's answers and the connections are made up: the list, the account's computers
// that join by themselves and the retries are the app's own.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer, { flatMap, fail, promise }] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
      import("effect/Effect"),
    ]);
    const connect = (entry: ConnectionCatalogEntry) => {
      const attempt = harness.attempts.get(entry.target.environmentId);
      return attempt === undefined
        ? fakeDriver.connect(entry)
        : flatMap(
            promise(() => attempt),
            (failure) => fail(failure as ConnectionAttemptError),
          );
    };
    return {
      ...actual,
      layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }),
    };
  },
);

const switchedOff = new ConnectionTransientError({
  reason: "endpoint-unavailable",
  detail: "The tunnel is down.",
  hop: "tunnel",
  via: "relay",
  failureCause: "tunnel_down",
});
const expired = new ConnectionBlockedError({
  reason: "authentication",
  detail: "The session expired.",
  hop: "server",
  via: "relay",
  failureCause: "session_expired",
});

const computer = (id: string, label: string, linkedAt: string) => ({
  environmentId: EnvironmentId.make(id),
  label,
  endpoint: {
    httpBaseUrl: `https://${id}.example.test`,
    wsBaseUrl: `wss://${id}.example.test`,
    providerKind: "cloudflare_tunnel" as const,
  },
  linkedAt,
});

function Devices() {
  const { environments } = useEnvironments();
  return (
    <section aria-label="Devices">
      <CloudEnvironmentConnectRows
        primaryEnvironmentId={null}
        savedEnvironments={environments.filter(
          ({ entry }) => entry.target._tag !== "PrimaryConnectionTarget",
        )}
        showSavedEnvironments
      />
    </section>
  );
}

/**
 * "Connect devices" for an account with these computers, in the order the relay lists them. The
 * app keeps a computer's state from one test to the next, so each test names its own.
 */
async function openDevices(
  accountId: string,
  computers: ReadonlyArray<ReturnType<typeof computer>>,
  attempts: Readonly<Record<string, Promise<unknown>>>,
) {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => harness.attempts.clear());
  for (const [id, attempt] of Object.entries(attempts)) harness.attempts.set(id, attempt);
  stack.use(installFakeEnvironment([]));
  const client = await runtime.runPromise(ManagedRelay.ManagedRelayClient);
  stack
    .use(vi.spyOn(client, "listEnvironments"))
    .mockImplementation(() => Effect.succeed(computers));
  stack.use(vi.spyOn(client, "getEnvironmentStatus")).mockImplementation(({ environmentId }) =>
    Effect.succeed({
      environmentId: EnvironmentId.make(environmentId),
      endpoint: computers.find((one) => one.environmentId === environmentId)!.endpoint,
      status: "online",
      checkedAt: "2027-01-01T12:00:00.000Z",
    }),
  );
  const encode = (part: object) => btoa(JSON.stringify(part)).replaceAll("=", "");
  const token = `${encode({ alg: "EdDSA" })}.${encode({ sub: accountId })}.AAAA`;
  stack.defer(() => setManagedRelaySession(appAtomRegistry, null));
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken: () => Promise.resolve(token),
  });
  const screen = stack.use(
    await render(
      <AppAtomRegistryProvider>
        <Devices />
      </AppAtomRegistryProvider>,
    ),
  );
  const lifetime = stack.move();
  const list = screen.getByRole("region", { name: "Devices" });
  return { list, [Symbol.asyncDispose]: () => lifetime.disposeAsync() };
}

const readListAgain = () =>
  runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refresh, undefined);

const isRed = (element: Element) => element.classList.contains("text-destructive");

it("shows a computer that is off as offline, last and dated, and a real fault in red", async () => {
  await using devices = await openDevices(
    "account-marks",
    [
      computer("studio-old", "studio", "2026-11-03T12:00:00.000Z"),
      computer("desk", "desk", "2026-12-02T12:00:00.000Z"),
      computer("studio-new", "studio", "2026-12-29T12:00:00.000Z"),
    ],
    { "studio-old": Promise.resolve(switchedOff), desk: Promise.resolve(expired) },
  );
  const { list } = devices;
  await expect
    .element(list)
    .toMatchTextContent(
      /^desk ?Connection failed\. Reason: The session expired\. ?Connection failed ?studio ?Linked Dec 29, 2026 ?Connected ?Connected ?studio ?Linked Nov 3, 2026 ?Offline ?Offline$/,
    );
  expect(isRed(list.getByText("Connection failed. Reason: The session expired.").element())).toBe(
    true,
  );
  expect(list.getByText("Offline").elements().some(isRed)).toBe(false);
});

it("moves no row while the pointer is over the list", async () => {
  const attempt = Promise.withResolvers<unknown>();
  await using devices = await openDevices(
    "account-order",
    [
      computer("attic", "attic", "2026-11-03T12:00:00.000Z"),
      computer("cellar", "cellar", "2026-12-29T12:00:00.000Z"),
    ],
    { attic: attempt.promise },
  );
  const { list } = devices;
  await expect.element(list).toMatchTextContent(/^attic.*Connecting.*cellar.*Connected$/);
  await userEvent.hover(list.getByText("cellar"));
  attempt.resolve(switchedOff);
  await expect.element(list).toMatchTextContent(/^attic.*Offline.*cellar.*Connected$/);
  await commands.resetPointer();
  await expect.element(list).toMatchTextContent(/^cellar.*Connected.*attic.*Offline$/);
});

it("puts a computer that joins while the pointer is over the list at its end", async () => {
  const computers = [
    computer("joins-attic", "attic", "2026-11-03T12:00:00.000Z"),
    computer("joins-cellar", "cellar", "2026-12-29T12:00:00.000Z"),
  ];
  const attempt = Promise.withResolvers<unknown>();
  await using devices = await openDevices("account-joins", computers, {
    "joins-attic": attempt.promise,
  });
  const { list } = devices;
  await expect.element(list).toMatchTextContent(/^attic.*Connecting.*cellar.*Connected$/);
  await userEvent.hover(list.getByText("cellar"));
  attempt.resolve(switchedOff);
  await expect.element(list).toMatchTextContent(/^attic.*Offline.*cellar.*Connected$/);
  computers.unshift(computer("joins-barn", "barn", "2026-12-30T12:00:00.000Z"));
  await readListAgain();
  await expect
    .element(list)
    .toMatchTextContent(/^attic.*Offline.*cellar.*Connected.*barn.*Connected$/);
  await commands.resetPointer();
  await expect
    .element(list)
    .toMatchTextContent(/^barn.*Connected.*cellar.*Connected.*attic.*Offline$/);
});

it("lets go of the order when the list empties under the pointer", async () => {
  const attic = computer("empties-attic", "attic", "2026-11-03T12:00:00.000Z");
  const cellar = computer("empties-cellar", "cellar", "2026-12-29T12:00:00.000Z");
  const computers = [attic, cellar];
  const attempt = Promise.withResolvers<unknown>();
  await using devices = await openDevices("account-empties", computers, {
    "empties-attic": attempt.promise,
  });
  const { list } = devices;
  await expect.element(list).toMatchTextContent(/^attic.*Connecting.*cellar.*Connected$/);
  await userEvent.hover(list.getByText("cellar"));
  computers.length = 0;
  await readListAgain();
  await expect.element(list).toMatchTextContent(/^$/);
  await commands.resetPointer();
  attempt.resolve(switchedOff);
  computers.push(attic, cellar);
  await readListAgain();
  await expect.element(list).toMatchTextContent(/^cellar.*Connected.*attic.*Offline$/);
});
