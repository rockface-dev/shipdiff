import { orchestrationProtocolCompatibilityError } from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { Discovery } from "@t3tools/client-runtime/relay";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";

/** A computer that hangs can hold its status back for ten seconds; nobody should wait that long. */
export const ACCOUNT_COMPUTERS_LIMIT_MS = 5_000;

/**
 * The account's computers were read and the app has added each one it adds by itself, so a list
 * shown now has no switch left that turns on its own.
 */
function computersSettled(
  discovery: Discovery.RelayEnvironmentDiscoveryState,
  entries: EnvironmentCatalogState["entries"],
): boolean {
  if (discovery.offline) return true;
  if (discovery.refreshing) return false;
  if (Option.isSome(discovery.error)) return true;
  // Right after a sign-in nothing is refreshing and nothing is listed: the list is still to come.
  if (!discovery.listed) return false;
  return [...discovery.environments.values()].every(({ environment, status }) => {
    if (entries.has(environment.environmentId)) return true;
    const descriptor = Option.getOrUndefined(status)?.descriptor;
    // One this app is too old or too new for is never added.
    return descriptor !== undefined && orchestrationProtocolCompatibilityError(descriptor) !== null;
  });
}

const accountComputersSettledAtom = Atom.make((get) =>
  computersSettled(
    get(relayEnvironmentDiscovery.stateValueAtom),
    get(environmentCatalog.catalogValueAtom).entries,
  ),
).pipe(Atom.withLabel("mobile:account-computers-settled"));

/** Resolves once the account's computers are settled, and after the limit in any case. */
export function accountComputersSettled(): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(limit);
      stop();
      resolve();
    };
    const limit = setTimeout(finish, ACCOUNT_COMPUTERS_LIMIT_MS);
    const stop = appAtomRegistry.subscribe(accountComputersSettledAtom, (settled) => {
      if (settled) finish();
    });
    if (appAtomRegistry.get(accountComputersSettledAtom)) finish();
  });
}
