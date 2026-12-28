import { ClerkProvider } from "@clerk/react";
import { AuthAdministrativeClientScopes } from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { ComponentProps, ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { cloudLinkStateAtom } from "~/cloud/cloudLinkState";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { CloudLinkRow } from "../settings/SavedEnvironmentRows";
import {
  ConnectOnboardingDialogHost,
  preloadConnectOnboardingDialog,
} from "./ConnectOnboardingDialogHost";

// The socket is the only fake layer, as in upstream's own tests of a whole window.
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

const ACCOUNT = "user_owner";
const NOT_LINKED = {
  linked: false,
  cloudUserId: null,
  relayUrl: null,
  relayIssuer: null,
  publishAgentActivity: false,
};
const LINKED = { ...NOT_LINKED, linked: true, managedTunnelActive: true, cloudUserId: ACCOUNT };

/** Clerk's own provider around an account that signs in when the test says so. */
function fakeClerk(onToken: () => void) {
  const user = { id: ACCOUNT };
  const session = {
    id: "session",
    status: "active",
    user,
    lastActiveToken: { jwt: { claims: { sub: ACCOUNT, sid: "session" } } },
    // Publishing starts by asking for this token.
    getToken: () => Promise.resolve(onToken()).then(() => "token"),
  };
  const signedOut = { client: {}, session: null, user: null, organization: null };
  const listeners = new Set<(resources: object) => void>();
  const clerk = {
    loaded: true,
    ...signedOut,
    // What Clerk's hooks read; a new object says that something changed.
    __internal_lastEmittedResources: signedOut as object,
    addListener: (listener: (resources: object) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signIn: async () => {
      // Only somebody seen signed out before is new here.
      await vi.waitFor(() => expect(listeners.size).toBeGreaterThan(0));
      await act(() => {
        const resources = { ...signedOut, session, user };
        Object.assign(clerk, resources, { __internal_lastEmittedResources: resources });
        for (const listener of listeners) listener(resources);
      });
    },
  };
  return clerk;
}

async function signInWith({
  shown,
  linkState = NOT_LINKED,
  managedPolicy,
}: {
  readonly shown: ReactNode;
  readonly linkState?: object;
  readonly managedPolicy?: NonNullable<
    Parameters<typeof installFakeEnvironment>[1]
  >["managedPolicy"];
}) {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => void vi.unstubAllEnvs());
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `pk_test_${btoa("clerk.example.test$")}`);
  vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "relay");
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");

  const sent: Array<unknown> = [];
  const save = Promise.withResolvers<void>();
  stack.use(installFakeEnvironment([], { managedPolicy }));
  stack.use(
    answerRpc(WS_METHODS.serverUpdateSettings, (input: { readonly patch: unknown }) => {
      sent.push(input.patch);
      return Effect.andThen(
        Effect.promise(() => save.promise),
        Effect.succeed({}),
      );
    }),
  );
  const environmentFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/api/connect/link-state")) return Response.json(linkState);
    const response = await environmentFetch(input, init);
    return url.endsWith("/api/auth/session")
      ? Response.json({ ...(await response.json()), scopes: AuthAdministrativeClientScopes })
      : response;
  };
  appAtomRegistry.refresh(cloudLinkStateAtom(ENVIRONMENT_ID));

  const clerk = fakeClerk(() => sent.push("publishes"));
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <ClerkProvider
          publishableKey={import.meta.env.VITE_CLERK_PUBLISHABLE_KEY}
          Clerk={clerk as unknown as ComponentProps<typeof ClerkProvider>["Clerk"]}
        >
          {shown}
        </ClerkProvider>
      </AppAtomRegistryProvider>,
    ),
  );
  await clerk.signIn();
  const disposables = stack.move();
  return { sent, save, [Symbol.asyncDispose]: () => disposables.disposeAsync() };
}

/** The window as the app shows it: loaded ahead of time, through its host. */
async function openSetUp(options: Omit<Parameters<typeof signInWith>[0], "shown"> = {}) {
  await preloadConnectOnboardingDialog();
  const signedIn = await signInWith({ ...options, shown: <ConnectOnboardingDialogHost /> });
  const next = page.getByRole("button", { name: "Continue" });
  await expect.element(next).toBeEnabled();
  return Object.assign(signedIn, {
    next,
    approval: page.getByRole("switch", { name: "Require approval for new devices" }),
  });
}

it("asks about new devices on a new computer, and saves that before it publishes", async () => {
  await using setUp = await openSetUp();
  await expect.element(setUp.approval).toBeChecked();
  await setUp.next.click();
  await expect.poll(() => setUp.sent).toEqual([{ requireConnectDeviceApproval: true }]);
  setUp.save.resolve();
  await expect
    .poll(() => setUp.sent)
    .toEqual([{ requireConnectDeviceApproval: true }, "publishes"]);
});

it("saves nothing when the person says no", async () => {
  await using setUp = await openSetUp();
  await setUp.approval.click();
  await setUp.next.click();
  await expect.poll(() => setUp.sent).toEqual(["publishes"]);
});

it("saves nothing when nothing is published", async () => {
  await using setUp = await openSetUp();
  await page.getByRole("switch", { name: "Publish this environment" }).click();
  await expect.element(setUp.approval).toBeChecked();
  await setUp.next.click();
  await expect.element(page.getByRole("button", { name: "Done" })).toBeVisible();
  expect(setUp.sent).toEqual([]);
});

it("shows what a policy holds, and publishes without touching it", async () => {
  await using setUp = await openSetUp({
    managedPolicy: { organization: "Example", lockedSettings: ["requireConnectDeviceApproval"] },
  });
  await expect.element(setUp.approval).not.toBeChecked();
  await expect.element(setUp.approval).toBeDisabled();
  await expect.element(setUp.approval).toHaveAccessibleDescription("Managed by Example.");
  await setUp.next.click();
  await expect.poll(() => setUp.sent).toEqual(["publishes"]);
});

it("does not switch approval on for a computer that is reachable already", async () => {
  await using setUp = await openSetUp({ linkState: LINKED });
  await expect.element(setUp.approval).not.toBeChecked();
});

it("asks on a computer that is linked for agent activity only", async () => {
  await using setUp = await openSetUp({ linkState: { ...LINKED, managedTunnelActive: false } });
  const reachable = page.getByRole("switch", { name: "Publish this environment" });
  await expect.element(reachable).not.toBeChecked();
  await expect.element(setUp.approval).toBeChecked();
});

it("saves approval before it publishes when Settings turns the tunnel on", async () => {
  await using settings = await signInWith({
    shown: (
      <CloudLinkRow
        environmentId={ENVIRONMENT_ID}
        canReadRelay
        canManageRelay
        connectDeviceApproval={{ required: false, canManage: true }}
      />
    ),
  });
  const connect = page.getByRole("switch", { name: "Enable T3 Connect" });
  await expect.element(connect).toBeEnabled();
  await connect.click();
  await expect.poll(() => settings.sent).toContainEqual({ requireConnectDeviceApproval: true });
  expect(settings.sent).toEqual(["publishes", { requireConnectDeviceApproval: true }]);
});
