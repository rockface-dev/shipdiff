import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { AtomCommand } from "./runtime.ts";
import { toldWhenLost } from "./toldWhenLost.ts";

/** `toldWhenLost` for a command that is made for one environment. A person's Cancel stays silent. */
export function gitActionToldWhenLost<W, A, E>(
  environmentId: EnvironmentId | null,
  command: AtomCommand<W, A, E>,
): AtomCommand<W, A, E | EnvironmentRpcUnavailableError> {
  if (environmentId === null) return command;
  const told = toldWhenLost({
    label: command.label,
    run: (registry, target: { readonly environmentId: EnvironmentId; readonly input: W }) =>
      command.run(registry, target.input),
  });
  return {
    label: command.label,
    run: (registry, input) => told.run(registry, { environmentId, input }),
  };
}
