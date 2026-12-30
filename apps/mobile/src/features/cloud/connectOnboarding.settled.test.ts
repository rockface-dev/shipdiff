// oxlint-disable t3code/no-mock-soup-in-tests -- the navigation and the account's list exist only in the app.
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { Discovery } from "@t3tools/client-runtime/relay";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const navigate = vi.hoisted(() => vi.fn());

vi.mock("../../lib/rootNavigation", () => ({
  rootNavigationRef: { navigate },
  whenRootNavigationReady: (run: () => void) => run(),
}));
vi.mock("./connectOnboardingOptOut", () => ({
  isConnectOnboardingOptedOut: () => Promise.resolve(false),
}));
vi.mock("../../state/relay", async () => {
  const { keepAlive, make } = await import("effect/reactivity/Atom");
  return { relayEnvironmentDiscovery: { stateValueAtom: keepAlive(make(null)) } };
});
vi.mock("../../connection/catalog", async () => {
  const { keepAlive, make } = await import("effect/reactivity/Atom");
  return { environmentCatalog: { catalogValueAtom: keepAlive(make(null)) } };
});

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { ACCOUNT_COMPUTERS_LIMIT_MS } from "./accountComputersSettled";
import { clearConnectOnboardingRequest, requestConnectOnboarding } from "./connectOnboarding";

type State = Discovery.RelayEnvironmentDiscoveryState;
const unread = new ConnectionTransientError({ reason: "timeout", detail: "No answer." });
const EMPTY = Discovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE;
const desk = EnvironmentId.make("desk");
const attic = EnvironmentId.make("attic");

const discover = (state: Partial<State>) =>
  appAtomRegistry.set(relayEnvironmentDiscovery.stateValueAtom as unknown as Atom.Writable<State>, {
    ...EMPTY,
    ...state,
  });
const join = (...ids: ReadonlyArray<EnvironmentId>) =>
  appAtomRegistry.set(environmentCatalog.catalogValueAtom as unknown as Atom.Writable<unknown>, {
    isReady: true,
    entries: new Map(ids.map((id) => [id, {}])),
  });
const computers = (availability: Discovery.RelayEnvironmentAvailability) =>
  new Map(
    [desk, attic].map((environmentId) => [
      environmentId,
      {
        environment: { environmentId } as Discovery.RelayDiscoveredEnvironment["environment"],
        availability,
        status: Option.none(),
        error: Option.none(),
      },
    ]),
  );

beforeEach(() => {
  vi.useFakeTimers();
  // What a sign-in starts from: nothing read yet, and nothing under way.
  discover({});
  join();
});
afterEach(() => {
  clearConnectOnboardingRequest();
  navigate.mockReset();
  vi.useRealTimers();
});

it("opens once, when every computer of the account has been added", async () => {
  requestConnectOnboarding("account-1");
  await vi.advanceTimersByTimeAsync(1_000);
  discover({ refreshing: true });
  await vi.advanceTimersByTimeAsync(500);
  discover({ refreshing: true, listed: true, environments: computers("checking") });
  await vi.advanceTimersByTimeAsync(500);
  discover({ listed: true, environments: computers("offline") });
  join(desk);
  await vi.advanceTimersByTimeAsync(100);
  expect(navigate).not.toHaveBeenCalled();

  join(desk, attic);
  await vi.advanceTimersByTimeAsync(0);
  expect(navigate).toHaveBeenCalledExactlyOnceWith("ConnectOnboarding");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(navigate).toHaveBeenCalledOnce();
});

it.each<[string, Partial<State>]>([
  ["is empty", { listed: true }],
  ["could not be read", { error: Option.some(unread) }],
  ["cannot be read without a network", { offline: true }],
])("opens after the settle delay when the list %s", async (_, state) => {
  discover(state);
  requestConnectOnboarding("account-1");
  await vi.advanceTimersByTimeAsync(600);
  expect(navigate).toHaveBeenCalledOnce();
});

it("opens after the limit when the list never comes", async () => {
  discover({ refreshing: true });
  requestConnectOnboarding("account-1");
  await vi.advanceTimersByTimeAsync(600 + ACCOUNT_COMPUTERS_LIMIT_MS - 1);
  expect(navigate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(navigate).toHaveBeenCalledOnce();
});

it("does not open for an account that signed out while its list was read", async () => {
  requestConnectOnboarding("account-1");
  await vi.advanceTimersByTimeAsync(1_000);
  clearConnectOnboardingRequest();
  discover({ listed: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(navigate).not.toHaveBeenCalled();
});

it("opens once when a second sign-in replaces the first while its list is read", async () => {
  requestConnectOnboarding("account-1");
  await vi.advanceTimersByTimeAsync(1_000);
  requestConnectOnboarding("account-2");
  discover({ listed: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(navigate).toHaveBeenCalledOnce();
});
