import { reportAtomCommandResult, settleAsyncResult } from "@t3tools/client-runtime/state/runtime";
import { decodeRelayJwt } from "@t3tools/shared/relayJwt";
import * as Effect from "effect/Effect";
import { useEffect } from "react";

import { runtime } from "../../lib/runtime";
import { unregisterAgentAwarenessDeviceForCurrentUser } from "../agent-awareness/remoteRegistration";

type TokenReader = () => Promise<string | null>;

// In memory only. Clerk reports a sign-out after its session is gone. The token still buys one from
// the relay for its minute, and finds the relay's own 30-minute token by its account after that.
let activeAccount: {
  readonly accountId: string;
  readonly readToken: TokenReader;
  lastToken: string | null;
} | null = null;

// Read for an account that is not active yet; the one before it may still be signing out.
let earlyToken: { readonly accountId: string; readonly token: string } | null = null;

// The relay deletes for the account a token names.
const namesAccount = (token: string, accountId: string) =>
  Effect.runSync(
    decodeRelayJwt(token).pipe(
      Effect.map((claims) => claims.sub === accountId),
      Effect.orElseSucceed(() => false),
    ),
  );

/**
 * Each account keeps only its own token: a read can end after the sign-out, and Clerk can have
 * changed accounts before it.
 */
export function rememberToken(accountId: string, read: TokenReader): TokenReader {
  const account = {
    accountId,
    lastToken: earlyToken?.accountId === accountId ? earlyToken.token : null,
    readToken: async () => {
      const token = await read();
      if (token && namesAccount(token, accountId)) account.lastToken = token;
      return token;
    },
  };
  activeAccount = account;
  earlyToken = null;
  return account.readToken;
}

/** For the connections a cold start restores: they read Clerk's token before the account is active. */
export function rememberEarlyToken(accountId: string, read: TokenReader): TokenReader {
  return async () => {
    const token = await read();
    if (token && namesAccount(token, accountId)) {
      if (activeAccount?.accountId === accountId) activeAccount.lastToken = token;
      else earlyToken = { accountId, token };
    }
    return token;
  };
}

/** Deletes this phone's entry of the account that left. The next account waits for it: hence the limit. */
export async function removeDeviceAtSignOut(): Promise<void> {
  const account = activeAccount;
  activeAccount = null;
  if (!account?.lastToken) return;
  const { accountId, lastToken } = account;
  const result = await settleAsyncResult(() =>
    runtime.runPromiseExit(
      // A relay token bought here serves this deletion alone: the caller empties the cache right after.
      unregisterAgentAwarenessDeviceForCurrentUser(
        () => Promise.resolve(lastToken),
        accountId,
      ).pipe(Effect.timeoutOption("10 seconds")),
    ),
  );
  reportAtomCommandResult(result, { label: "cloud device sign-out" });
}

/** For the screen with Clerk's sign-out button. */
export function useTokenForSignOut(): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads Clerk's token once when the account screen opens
  useEffect(() => void activeAccount?.readToken().catch(() => null), []);
}
