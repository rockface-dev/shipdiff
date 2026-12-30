import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";

import type { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { AtomCommand } from "./runtime.ts";
import { toldWhenLost } from "./toldWhenLost.ts";

/** `toldWhenLost` in words that fit a commit, a push or a pull: it can be done all the same. */
export const gitToldWhenLost = <W extends { readonly environmentId: EnvironmentId }, A, E>(
  command: AtomCommand<W, A, E>,
) =>
  toldWhenLost(command, [
    msg("The connection dropped before the answer came. Check whether it was done."),
  ]);

/** The same for a command that is made for one environment. A person's Cancel stays silent. */
export function gitActionToldWhenLost<W, A, E>(
  environmentId: EnvironmentId | null,
  command: AtomCommand<W, A, E>,
): AtomCommand<W, A, E | EnvironmentRpcUnavailableError> {
  if (environmentId === null) return command;
  const told = gitToldWhenLost({
    label: command.label,
    run: (registry, target: { readonly environmentId: EnvironmentId; readonly input: W }) =>
      command.run(registry, target.input),
  });
  return {
    label: command.label,
    run: (registry, input) => told.run(registry, { environmentId, input }),
  };
}
