import { ManagedRelay, managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "@effect/vitest";
import { afterEach, vi } from "vite-plus/test";

import { launchIsSettled } from "../../lib/launchSettled";
import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  activateCloudRelayAccount,
  cloudAccountService,
  deactivateCloudRelayAccount,
} from "./cloudAccountService";
import {
  setAgentAwarenessRelayTokenProvider,
  unregisterAgentAwarenessDeviceForCurrentUser,
} from "../agent-awareness/remoteRegistration";
import { requestConnectOnboarding } from "./connectOnboarding";
import { relaySessionRestore } from "./relaySessionRestore";
import {
  getComposerCloudAccountId,
  restoreCloudComposerDrafts,
} from "../../state/use-composer-drafts";

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("@clerk/expo", () => ({
  ClerkProvider: vi.fn(),
  useAuth: vi.fn(),
}));

vi.mock("@clerk/expo/token-cache", () => ({
  tokenCache: {},
}));

vi.mock("../../lib/runtime", () => ({
  runtime: {
    runPromiseExit: vi.fn(),
  },
}));

vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    removeRelayEnvironments: {},
  },
}));

vi.mock("expo-secure-store", () => ({
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  deleteItemAsync: vi.fn(async () => undefined),
}));

const removeCloudEnvironments = vi.hoisted(() => vi.fn());
vi.mock("./cloud-drafts", () => ({
  removeCloudEnvironments: { label: "remove", run: removeCloudEnvironments },
}));
vi.mock("./connectOnboarding", () => ({
  clearConnectOnboardingRequest: vi.fn(),
  requestConnectOnboarding: vi.fn(),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerCloudAccountId: vi.fn(async () => null),
  restoreCloudComposerDrafts: vi.fn(async () => undefined),
}));

vi.mock("./publicConfig", () => ({
  resolveCloudPublicConfig: vi.fn(() => ({
    clerk: { publishableKey: null },
    relay: { url: null },
  })),
  resolveRelayClerkTokenOptions: vi.fn(),
}));

vi.mock("../agent-awareness/remoteRegistration", () => ({
  releaseAgentAwarenessRelayTokenProvider: vi.fn(),
  setAgentAwarenessRelayTokenProvider: vi.fn(),
  unregisterAgentAwarenessDeviceForCurrentUser: vi.fn(),
}));

type ClerkListener = (resources: { readonly user: { readonly id: string } | null }) => void;

function fakeClerk() {
  const listeners = new Set<ClerkListener>();
  const clerk = {
    session: null,
    addListener: (listener: ClerkListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as Parameters<typeof cloudAccountService.attach>[0];
  const emit = (userId: string | null) => {
    for (const listener of listeners) listener({ user: userId === null ? null : { id: userId } });
  };
  return { clerk, emit };
}

afterEach(() => {
  deactivateCloudRelayAccount();
  vi.clearAllMocks();
});

describe("CloudAuthProvider relay account isolation", () => {
  it("clears relay and agent-awareness credentials before cleanup can fail", async () => {
    const tokenProvider = async () => "account-1-token";
    activateCloudRelayAccount("account-1", tokenProvider);
    expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1");

    deactivateCloudRelayAccount();
    const cleanup = Promise.reject(new Error("Persistence removal failed.")).catch(() => undefined);

    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
    expect(vi.mocked(setAgentAwarenessRelayTokenProvider)).toHaveBeenLastCalledWith(null);
    await cleanup;
  });
});

describe("cloudAccountService", () => {
  it("activates the signed-in account once its drafts are restored", async () => {
    const { clerk, emit } = fakeClerk();
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(clerk) };

    emit("account-1");
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();

    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );
    expect(vi.mocked(restoreCloudComposerDrafts)).toHaveBeenCalledWith("account-1");
    // Clerk already had this account on its first emission, so this is not a fresh sign-in.
    expect(vi.mocked(requestConnectOnboarding)).not.toHaveBeenCalled();
  });

  it("removes another account's machines during the launch, before the list shows them", async () => {
    vi.mocked(getComposerCloudAccountId).mockResolvedValueOnce("account-1");
    removeCloudEnvironments.mockReturnValue(Effect.succeed(AsyncResult.success(undefined)));
    vi.mocked(runtime.runPromiseExit).mockResolvedValue(Exit.void);
    const { clerk, emit } = fakeClerk();
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(clerk) };

    const activated = Promise.withResolvers<void>();
    using _session = {
      [Symbol.dispose]: appAtomRegistry.subscribe(managedRelaySessionAtom, (session) => {
        if (session?.accountId === "account-2") activated.resolve();
      }),
    };

    // Nothing in this test ends the launch.
    emit("account-2");
    await activated.promise;
    expect(launchIsSettled()).toBe(false);
    expect(removeCloudEnvironments.mock.calls[0]?.[1]).toBe("account-1");
  });
});

const RELAY = "https://relay.example.test";

function clerkToken(subject: string, minute: number): string {
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replaceAll("=", "");
  return `${encode({ alg: "RS256" })}.${encode({ sub: subject, minute })}.c2lnbmF0dXJl`;
}

/** A phone on the relay's real client, with a token of account-1 from an earlier request. */
const makePhoneOnRelay = Effect.gen(function* () {
  const relay = {
    log: [] as Array<string>,
    /** A Clerk token holds in the minute it was read, also after its session is gone. */
    minute: 0,
    fails: false,
    tokens: [
      {
        accountId: "account-1",
        clientId: "t3-mobile",
        relayUrl: RELAY,
        thumbprint: "phone-key",
        scopes: ["mobile:registration"],
        accessToken: "old-token",
        expiresAtMillis: Number.MAX_SAFE_INTEGER,
      },
    ] as ReadonlyArray<ManagedRelay.ManagedRelayAccessTokenCacheEntry>,
  };
  const fetchFn = (async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/v1/client/dpop-token") {
      const form = new URLSearchParams(await new Request(String(input), init).text());
      const claims = JSON.parse(atob(form.get("subject_token")!.split(".")[1]!));
      if (claims.minute !== relay.minute) return new Response(null, { status: 401 });
      return Response.json({
        access_token: `new-token-of-${claims.sub}`,
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "DPoP",
        expires_in: 1_800,
        scope: "mobile:registration",
      });
    }
    const token = new Headers(init?.headers).get("authorization");
    relay.log.push(`${init?.method} ${pathname} ${token}`);
    if (relay.fails) return new Response(null, { status: 503 });
    return Response.json(init?.method === "DELETE" ? { ok: true } : { aggregate: null });
  }) satisfies typeof globalThis.fetch;
  const services = yield* Layer.build(
    ManagedRelay.layer({
      relayUrl: RELAY,
      clientId: "t3-mobile",
      accessTokenStore: {
        load: Effect.sync(() => relay.tokens),
        save: (entries) =>
          Effect.sync(() => {
            relay.tokens = entries;
          }),
        clear: Effect.sync(() => {
          relay.tokens = [];
          relay.log.push("tokens cleared");
        }),
      },
    }).pipe(
      Layer.provide(
        Layer.succeed(
          ManagedRelay.ManagedRelayDpopSigner,
          ManagedRelay.ManagedRelayDpopSigner.of({
            thumbprint: Effect.succeed("phone-key"),
            createProof: () => Effect.succeed("proof"),
          }),
        ),
      ),
      Layer.provide(layerRemoteHttpClient(fetchFn)),
    ),
  );
  const run = yield* FiberSet.makeRuntimePromise<ManagedRelay.ManagedRelayClient>().pipe(
    Effect.provide(services),
  );
  vi.mocked(runtime.runPromiseExit).mockImplementation(((
    effect: Effect.Effect<void, never, ManagedRelay.ManagedRelayClient>,
  ) => run(Effect.exit(effect))) as never);
  removeCloudEnvironments.mockReturnValue(Effect.void);
  vi.mocked(unregisterAgentAwarenessDeviceForCurrentUser).mockImplementation(
    (readToken) =>
      Effect.gen(function* () {
        const token = yield* Effect.promise(readToken);
        if (!token) return;
        const client = yield* ManagedRelay.ManagedRelayClient;
        yield* client.unregisterDevice({ clerkToken: token, deviceId: "this-phone" });
      }).pipe(Effect.ignore) as ReturnType<typeof unregisterAgentAwarenessDeviceForCurrentUser>,
  );
  let readToken: () => Promise<string | null> = async () => null;
  vi.mocked(setAgentAwarenessRelayTokenProvider).mockImplementation((provider, accountId) => {
    if (!provider) return;
    readToken = provider;
    relay.log.push(`registers ${accountId}`);
  });

  const { clerk, emit } = fakeClerk();
  /** Clerk's session changes first; the app hears of it with `emit`. */
  const setSession = (
    accountId: string | null,
    getToken = async () => clerkToken(accountId ?? "", relay.minute),
  ) => {
    Object.assign(clerk, { session: accountId === null ? null : { getToken } });
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => cloudAccountService.attach(clerk)),
    (detach) =>
      Effect.sync(() => {
        detach();
        vi.mocked(runtime.runPromiseExit).mockReset();
        vi.mocked(unregisterAgentAwarenessDeviceForCurrentUser).mockReset();
        vi.mocked(setAgentAwarenessRelayTokenProvider).mockReset();
      }),
  );
  return {
    relay,
    emit,
    setSession,
    /** Signs in and reads Clerk's token, as registering the phone does. */
    signIn: async (accountId: string) => {
      setSession(accountId);
      emit(accountId);
      await vi.waitFor(() =>
        expect(cloudAccountService.getState()).toEqual({ _tag: "Active", accountId }),
      );
      await readToken();
    },
    readToken: () => readToken(),
    forgetRelayToken: () =>
      run(Effect.flatMap(ManagedRelay.ManagedRelayClient, (client) => client.resetTokenCache)),
    signOut: () => {
      setSession(null);
      emit(null);
    },
    cleared: () => vi.waitFor(() => expect(relay.log).toContain("tokens cleared")),
  };
});

describe("the phone's entry at the relay", () => {
  type Phone = Effect.Success<typeof makePhoneOnRelay>;
  const onPhone = (name: string, use: (phone: Phone) => Promise<void>) =>
    it.effect(name, () =>
      Effect.flatMap(makePhoneOnRelay, (phone) => Effect.promise(() => use(phone))),
    );

  onPhone("is deleted after Clerk's session is gone and its token too old", async (phone) => {
    await phone.signIn("account-1");
    phone.relay.minute += 2;
    phone.signOut();
    expect(cloudAccountService.getState()).toEqual({ _tag: "SignedOut" });
    await phone.cleared();
    expect(phone.relay.log).toEqual([
      "registers account-1",
      "DELETE /v1/mobile/devices/this-phone DPoP old-token",
      "tokens cleared",
    ]);
  });

  onPhone(
    "is deleted when the relay's token ran out and the account screen read Clerk's",
    async (phone) => {
      await phone.signIn("account-1");
      await phone.forgetRelayToken();
      phone.relay.minute += 40;
      await phone.readToken();
      phone.relay.log.length = 0;
      phone.signOut();
      await phone.cleared();
      expect(phone.relay.log).toEqual([
        "DELETE /v1/mobile/devices/this-phone DPoP new-token-of-account-1",
        "tokens cleared",
      ]);
      expect(phone.relay.tokens).toEqual([]);
    },
  );

  onPhone(
    "is deleted also when the drafts could not be kept, which still fails the switch",
    async (phone) => {
      await phone.signIn("account-1");
      removeCloudEnvironments.mockReturnValueOnce(Effect.die("disk full"));
      phone.setSession("account-2");
      phone.emit("account-2");
      await vi.waitFor(() =>
        expect(cloudAccountService.getState()).toMatchObject({ _tag: "Failed" }),
      );
      expect(phone.relay.log).toEqual([
        "registers account-1",
        "DELETE /v1/mobile/devices/this-phone DPoP old-token",
        "tokens cleared",
      ]);
    },
  );

  onPhone(
    "is deleted when only a restored connection read the token, before the account was active",
    async (phone) => {
      await phone.signIn("account-1");
      const observe = vi.spyOn(relaySessionRestore, "observe");
      const drafts = Promise.withResolvers<void>();
      vi.mocked(restoreCloudComposerDrafts).mockReturnValueOnce(drafts.promise);
      phone.setSession("account-2");
      phone.emit("account-2");
      await observe.mock.lastCall?.[1]?.readClerkToken();
      drafts.resolve();
      await vi.waitFor(() =>
        expect(cloudAccountService.getState()).toEqual({ _tag: "Active", accountId: "account-2" }),
      );
      phone.signOut();
      await vi.waitFor(() =>
        expect(phone.relay.log.filter((entry) => entry === "tokens cleared")).toHaveLength(2),
      );
      expect(phone.relay.log).toEqual([
        "registers account-1",
        "DELETE /v1/mobile/devices/this-phone DPoP old-token",
        "tokens cleared",
        "registers account-2",
        "DELETE /v1/mobile/devices/this-phone DPoP new-token-of-account-2",
        "tokens cleared",
      ]);
    },
  );

  onPhone("is deleted for the account that left, before the next one registers", async (phone) => {
    await phone.signIn("account-1");
    await phone.signIn("account-2");
    expect(phone.relay.log).toEqual([
      "registers account-1",
      "DELETE /v1/mobile/devices/this-phone DPoP old-token",
      "tokens cleared",
      "registers account-2",
    ]);
  });

  onPhone(
    "is deleted with its own token when a read during the switch gives the next one's",
    async (phone) => {
      await phone.signIn("account-1");
      const drafts = Promise.withResolvers<void>();
      removeCloudEnvironments.mockReturnValueOnce(Effect.promise(() => drafts.promise));
      phone.setSession("account-2");
      phone.emit("account-2");
      // The account screen opens while the clean-up of account-1 waits.
      await phone.readToken();
      drafts.resolve();
      await phone.signIn("account-2");
      expect(phone.relay.log).toEqual([
        "registers account-1",
        "DELETE /v1/mobile/devices/this-phone DPoP old-token",
        "tokens cleared",
        "registers account-2",
      ]);
    },
  );

  onPhone(
    "is deleted for the next account when a read of the one before ends late",
    async (phone) => {
      await phone.signIn("account-1");
      const slow = Promise.withResolvers<string>();
      phone.setSession("account-1", () => slow.promise);
      const lateRead = phone.readToken();
      await phone.signIn("account-2");
      slow.resolve(clerkToken("account-1", phone.relay.minute));
      await lateRead;
      phone.relay.log.length = 0;
      phone.signOut();
      await phone.cleared();
      expect(phone.relay.log).toEqual([
        "DELETE /v1/mobile/devices/this-phone DPoP new-token-of-account-2",
        "tokens cleared",
      ]);
    },
  );

  it.effect("holds up neither the sign-out nor the next account when the relay does not help", () =>
    Effect.gen(function* () {
      const phone = yield* makePhoneOnRelay;
      const unregister = vi.mocked(unregisterAgentAwarenessDeviceForCurrentUser);
      yield* Effect.promise(async () => {
        await phone.signIn("account-1");
        phone.relay.fails = true;
        phone.signOut();
        expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
        await phone.signIn("account-2");
        expect(phone.relay.log).toContain("DELETE /v1/mobile/devices/this-phone DPoP old-token");

        unregister.mockClear().mockReturnValueOnce(Effect.never);
        phone.setSession("account-3");
        phone.emit("account-3");
        expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
        await vi.waitFor(() =>
          expect(unregister).toHaveBeenCalledWith(expect.any(Function), "account-2"),
        );
      });
      yield* TestClock.adjust("10 seconds");
      yield* Effect.promise(() => phone.signIn("account-3"));
    }),
  );
});
