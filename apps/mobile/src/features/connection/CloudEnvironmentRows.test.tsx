// oxlint-disable t3code/no-mock-soup-in-tests -- the native views and the connections exist only in the app.
import { RegistryContext } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";

const Children = vi.hoisted(
  () =>
    ({ children }: { children?: ReactNode }) =>
      children,
);
const nothing = vi.hoisted(() => () => null);

vi.mock("react-native", () => ({
  Pressable: Children,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useWindowDimensions: () => ({ fontScale: harness.fontScale }),
}));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isSignedIn: true }) }));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => true }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({ EnvironmentMachineSymbol: nothing }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: nothing }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: nothing }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    "aria-hidden": hidden,
  }: {
    children?: ReactNode;
    className?: string;
    "aria-hidden"?: boolean;
  }) => (hidden ? null : <p className={className}>{children}</p>),
}));
vi.mock("../../components/ui/Button", () => ({ Button: nothing }));
vi.mock("../../components/ui/ThemedSwitch", () => ({ ThemedSwitch: nothing }));
vi.mock("../../lib/copyTextWithHaptic", () => ({}));
vi.mock("./ConnectionStatusDot", () => ({ ConnectionStatusDot: nothing }));
vi.mock("./ConnectionTraceId", () => ({
  ConnectionTraceId: ({ traceId }: { traceId: string }) => ` Trace ID: ${traceId}`,
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: null } }));
vi.mock("../../lib/openExternalUrl", () => ({}));
vi.mock("../../state/server", async () => {
  const { make } = await import("effect/reactivity/Atom");
  const none = make(null);
  return { serverEnvironment: { configValueAtom: () => none } };
});
vi.mock("../../state/presentation", async () => {
  const { family, make } = await import("effect/reactivity/Atom");
  const { presentConnectionState } = await import("@t3tools/client-runtime/connection");
  return {
    environmentPresentations: {
      presentationAtom: family((id: string) =>
        make(() => ({
          entry: harness.entries.get(id),
          connection: presentConnectionState(harness.states.get(id)!),
          serverConfig: null,
        })),
      ),
    },
  };
});
vi.mock("../../connection/catalog", async () => {
  const { family, make } = await import("effect/reactivity/Atom");
  const { success } = await import("effect/reactivity/AsyncResult");
  return {
    environmentCatalog: {
      catalogValueAtom: make(() => ({ isReady: true, entries: harness.entries })),
      stateAtom: family((id: string) => make(() => success(harness.states.get(id)))),
    },
  };
});
vi.mock("../../state/relay", async () => {
  const { keepAlive, make } = await import("effect/reactivity/Atom");
  return { relayEnvironmentDiscovery: { stateValueAtom: keepAlive(make({})) } };
});
vi.mock("./useConnectionController", () => ({
  useConnectionController: () => ({
    relayEnvironments: [...harness.discovered.values()].map((entry) => ({
      ...entry,
      status: Option.getOrNull(entry.status),
      error: null,
      traceId: null,
    })),
    availableRelayEnvironments: [...harness.discovered.values()]
      .filter((entry) => !harness.entries.has(entry.environment.environmentId))
      .map((entry) => ({ ...entry, status: Option.getOrNull(entry.status), error: null })),
    relayDiscovery: { isRefreshing: false, isOffline: false, error: null, errorTraceId: null },
  }),
}));

const harness = vi.hoisted(() => ({
  fontScale: 1,
  entries: new Map<string, object>(),
  states: new Map<string, SupervisorConnectionState>(),
  discovered: new Map<
    string,
    {
      environment: { environmentId: string; label: string; linkedAt: string };
      availability: string;
      status: Option.Option<Partial<RelayEnvironmentStatusResponse>>;
      error: Option.Option<never>;
    }
  >(),
}));

import { relayEnvironmentDiscovery } from "../../state/relay";
import { CloudEnvironmentRows } from "./CloudEnvironmentRows";
import { isAway } from "./environmentRowMarks";

const tunnelDown = new ConnectionTransientError({
  reason: "endpoint-unavailable",
  detail: "The tunnel is down.",
  traceId: "trace-1",
  hop: "tunnel",
  via: "relay",
  failureCause: "tunnel_down",
});
const refused = new ConnectionBlockedError({
  reason: "authentication",
  detail: "The session expired.",
  traceId: "trace-2",
  hop: "server",
  via: "relay",
  failureCause: "session_expired",
});

function add(
  id: string,
  label: string,
  linkedAt: string,
  state: Partial<SupervisorConnectionState>,
  status: Option.Option<Partial<RelayEnvironmentStatusResponse>> = Option.none(),
): ConnectedEnvironmentSummary {
  const environmentId = EnvironmentId.make(id);
  harness.entries.set(id, {
    enabled: true,
    target: { _tag: "RelayConnectionTarget", environmentId, label },
    profile: Option.none(),
  });
  const full = { ...AVAILABLE_CONNECTION_STATE, desired: true, ...state };
  harness.states.set(id, full);
  harness.discovered.set(id, {
    environment: { environmentId, label, linkedAt },
    availability: "online",
    status,
    error: Option.none(),
  });
  const error = full.lastFailure;
  return {
    environmentId,
    environmentLabel: label,
    displayUrl: "",
    isRelayManaged: true,
    isEnabled: true,
    isPinned: false,
    connectionState:
      full.phase === "backoff" ? "reconnecting" : full.phase === "blocked" ? "error" : "connected",
    connectionError: error?.message ?? null,
    connectionErrorTraceId: error?.traceId ?? null,
  };
}

/** The list as an app shows it: `read` gives its rows, `account` changes what discovery holds. */
function show(environments: ReadonlyArray<ConnectedEnvironmentSummary>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const account = (refreshing: boolean) =>
    act(() => {
      registry.set(relayEnvironmentDiscovery.stateValueAtom as never, {
        environments: new Map(harness.discovered),
        refreshing,
        error: Option.none(),
      });
      root.render(
        <RegistryContext value={registry}>
          <CloudEnvironmentRows
            connectedCloudEnvironments={[...environments]}
            onSetEnvironmentEnabled={() => {}}
            onRemoveEnvironment={() => {}}
            showHeader={false}
          />
        </RegistryContext>,
      );
    });
  account(false);
  return {
    account,
    read: () =>
      [...container.querySelectorAll("p")].map((line) => ({
        text: line.textContent,
        red: line.className.includes("text-danger"),
      })),
    /** What stands on one line with the first computer's name. */
    nameLine: () => container.querySelector("p")?.parentElement?.textContent,
    close: () => act(() => root.unmount()),
  };
}

function rows(environments: ReadonlyArray<ConnectedEnvironmentSummary>) {
  const list = show(environments);
  const lines = list.read();
  list.close();
  return lines;
}

afterEach(() => {
  harness.fontScale = 1;
  harness.entries.clear();
  harness.states.clear();
  harness.discovered.clear();
  vi.unstubAllGlobals();
});

it("shows a computer that is away as offline, last, and dated when it shares its name", () => {
  const old = add("old", "studio", "2026-11-03T12:00:00.000Z", {
    phase: "backoff",
    lastFailure: tunnelDown,
  });
  const now = add("now", "studio", "2026-12-29T12:00:00.000Z", { phase: "connected" });
  expect(rows([old, now])).toEqual([
    { text: "studio", red: false },
    { text: "Linked Dec 29, 2026", red: false },
    { text: "Connected", red: false },
    { text: "studio", red: false },
    { text: "Linked Nov 3, 2026", red: false },
    { text: "Offline", red: false },
  ]);
});

it("keeps a fault a person can act on in red, with its trace ID and in its place", () => {
  const expired = add("a", "desk", "2026-12-29T12:00:00.000Z", {
    phase: "blocked",
    lastFailure: refused,
  });
  const fine = add("b", "attic", "2026-12-29T12:00:00.000Z", { phase: "connected" });
  expect(rows([expired, fine])).toEqual([
    { text: "desk", red: false },
    { text: "This device's session on desk expired Trace ID: trace-2", red: true },
    { text: "attic", red: false },
    { text: "Connected", red: false },
  ]);
});

it("goes by the last attempt, and by the relay's check before the first one", () => {
  const down = { status: "offline", endpointFailure: "tunnel_down" } as const;
  const connecting = { phase: "connecting", network: "online", lastFailure: null } as const;
  expect(isAway(connecting, down)).toBe(true);
  expect(isAway({ ...connecting, lastFailure: refused }, down)).toBe(false);
  // Awake, but the app on it does not answer: starting it is up to the person.
  expect(isAway(connecting, { status: "offline", endpointFailure: "origin_unreachable" })).toBe(
    false,
  );
  // Without a network this phone cannot know who is away.
  expect(isAway({ ...connecting, network: "offline", lastFailure: tunnelDown }, down)).toBe(false);
  expect(isAway({ ...connecting, phase: "connected" }, down)).toBe(false);
});

it("shows a new fault although the relay had removed the tunnel before", () => {
  const released = { status: "offline", offlineReason: "tunnel_released" } as const;
  const after = (failure: ConstructorParameters<typeof ConnectionTransientError>[0]) =>
    isAway(
      { phase: "backoff", network: "online", lastFailure: new ConnectionTransientError(failure) },
      released,
    );
  const detail = "";
  const relay = { detail, hop: "tunnel", via: "relay" } as const;
  expect(after({ ...relay, reason: "endpoint-unavailable", failureCause: "tunnel_down" })).toBe(
    true,
  );
  // The address of a removed tunnel leads nowhere.
  expect(after({ ...relay, reason: "endpoint-unavailable", failureCause: "dns" })).toBe(true);

  expect(after({ ...relay, reason: "timeout", failureCause: "timeout" })).toBe(false);
  expect(after({ ...relay, reason: "endpoint-unavailable", failureCause: "timeout" })).toBe(false);
  // This device could not reach the tunnel; the relay could.
  expect(after({ ...relay, reason: "network" })).toBe(false);
  expect(after({ ...relay, reason: "transport" })).toBe(false);
  expect(
    after({
      detail,
      hop: "tunnel",
      reason: "endpoint-unavailable",
      failureCause: "tunnel_pending",
    }),
  ).toBe(false);
  expect(
    isAway(
      {
        phase: "blocked",
        network: "online",
        lastFailure: new ConnectionBlockedError({
          detail,
          hop: "tunnel",
          reason: "permission",
          failureCause: "tunnel_not_enabled",
        }),
      },
      released,
    ),
  ).toBe(false);
});

it("keeps the order, the words and the dates while the list is read again", () => {
  const down = Option.some({ status: "offline", endpointFailure: "tunnel_down" } as const);
  const old = add("old", "studio", "2026-11-03T12:00:00.000Z", { phase: "connecting" }, down);
  const now = add("now", "attic", "2026-12-29T12:00:00.000Z", { phase: "connected" });
  // Not added on this device, so its row comes from the account's list alone.
  add("other", "studio", "2026-12-01T12:00:00.000Z", {});
  harness.entries.delete("other");
  const list = show([old, now]);
  const before = list.read();
  expect(before.slice(0, 5).map((line) => line.text)).toEqual([
    "attic",
    "Connected",
    "studio",
    "Linked Nov 3, 2026",
    "Offline",
  ]);

  const discovered = [...harness.discovered];
  harness.discovered.clear();
  list.account(true);
  expect(list.read()).toEqual(before.slice(0, 5));

  for (const [id, entry] of discovered) {
    harness.discovered.set(id, { ...entry, availability: "checking", status: Option.none() });
  }
  list.account(true);
  expect(list.read().slice(0, 5)).toEqual(before.slice(0, 5));

  for (const [id, entry] of discovered) harness.discovered.set(id, entry);
  list.account(false);
  expect(list.read()).toEqual(before);
  list.close();
});

it("goes by the names on the rows, not by the account's", () => {
  const connected = { phase: "connected" } as const;
  const one = add("one", "studio", "2026-11-03T12:00:00.000Z", connected);
  const two = add("two", "studio", "2026-12-29T12:00:00.000Z", connected);
  const texts = (first: string, second: string) =>
    rows([
      { ...one, environmentLabel: first },
      { ...two, environmentLabel: second },
    ]).map((line) => line.text);
  expect(texts("studio", "attic")).toEqual(["studio", "Connected", "attic", "Connected"]);
  expect(texts("attic", "attic")).toEqual([
    "attic",
    "Linked Nov 3, 2026",
    "Connected",
    "attic",
    "Linked Dec 29, 2026",
    "Connected",
  ]);
});

it("puts the date on a line of its own when large text would cut the name and the date", () => {
  const computers = [
    add("new", "studio", "2026-12-29T12:00:00.000Z", { phase: "connected" }),
    add("old", "studio", "2026-11-03T12:00:00.000Z", { phase: "connected" }),
  ];
  const lines = () => {
    const list = show(computers);
    const seen = { name: list.nameLine(), all: list.read().map((line) => line.text) };
    list.close();
    return seen;
  };
  const usual = lines();
  expect(usual.name).toBe("studioLinked Dec 29, 2026");
  harness.fontScale = 3;
  const large = lines();
  expect(large.name).toBe("studio");
  expect(large.all).toEqual(usual.all);
});
