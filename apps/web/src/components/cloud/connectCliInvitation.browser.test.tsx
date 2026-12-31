import { ClerkProvider } from "@clerk/react";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ConnectCliAuthorizeSurface } from "./ConnectCliAuthSurface";

const INVITATION = /Accounts are by invitation for now\. No account\?/;

/** The page a terminal opens, for somebody who is signed in to Clerk or not, or whose browser cannot load it. */
async function openPage(account: { readonly id: string } | null, loads = true) {
  await using stack = new AsyncDisposableStack();
  const before = window.location.href;
  stack.defer(() => window.history.replaceState(null, "", before));
  window.history.replaceState(null, "", "#state=state&challenge=challenge&port=4199");

  const session = account && {
    id: "session",
    status: "active",
    user: account,
    lastActiveToken: { jwt: { claims: { sub: account.id, sid: "session" } } },
  };
  const resources = { client: {}, session, user: account, organization: null };
  const openSignIn = vi.fn();
  const clerk = {
    loaded: loads,
    ...resources,
    __internal_lastEmittedResources: resources,
    addListener: () => () => undefined,
    // Asked only when it is not loaded yet.
    load: () => {
      throw new Error("The sign-in cannot be loaded.");
    },
    openSignIn,
  };
  const screen = stack.use(
    await render(
      <ClerkProvider
        publishableKey={`pk_test_${btoa("clerk.example.test$")}`}
        Clerk={clerk as unknown as ComponentProps<typeof ClerkProvider>["Clerk"]}
      >
        <ConnectCliAuthorizeSurface />
      </ClerkProvider>,
    ),
  );
  const disposables = stack.move();
  return { screen, openSignIn, [Symbol.asyncDispose]: () => disposables.disposeAsync() };
}

it("says what works without an account, beside the button to sign in", async () => {
  await using page = await openPage(null);
  await expect.element(page.screen.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect.element(page.screen.getByText(INVITATION)).toBeVisible();
  expect(page.openSignIn).toHaveBeenCalledOnce();
});

it("says it too when the sign-in cannot be loaded", async () => {
  await using page = await openPage(null, false);
  await expect.element(page.screen.getByRole("button", { name: "Retry sign-in" })).toBeVisible();
  await expect.element(page.screen.getByText(INVITATION)).toBeVisible();
  expect(page.openSignIn).not.toHaveBeenCalled();
});

it("says nothing of it to somebody who is signed in", async () => {
  await using page = await openPage({ id: "user_owner" });
  await expect.element(page.screen.getByText(/Redirecting to authorize/)).toBeVisible();
  expect(page.screen.getByText(INVITATION).query()).toBeNull();
  expect(page.openSignIn).not.toHaveBeenCalled();
});
