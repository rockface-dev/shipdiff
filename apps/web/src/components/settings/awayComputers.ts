import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type M, msg } from "gt-react";

import { readEnvironment } from "../../state/environments";

/**
 * The computers of the chosen scope that a save does not reach, in the form of refused saves.
 * One the person has switched off is not missing.
 */
export function awayComputers(
  environments: ReadonlyArray<
    Parameters<typeof supportsSharedSettingsSync>[0] & {
      readonly environmentId: EnvironmentId;
      readonly label: string;
    }
  >,
  m: M,
) {
  return environments.flatMap((environment) =>
    supportsSharedSettingsSync(environment) ||
    readEnvironment(environment.environmentId)?.entry.enabled !== true
      ? []
      : [{ label: environment.label, message: m(msg("The environment is not connected.")) }],
  );
}
