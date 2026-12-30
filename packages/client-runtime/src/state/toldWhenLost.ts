import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";

import { type MarkedText, translatableMessage } from "../errors/translatable.ts";
import { EnvironmentRpcUnavailableError, isLostTransportCause } from "../rpc/client.ts";
import { type AtomCommand, isEnvironmentRpcUnavailable } from "./runtime.ts";

/**
 * Gives a command that got no answer a reason to show. A dropped connection interrupts the request,
 * and callers say nothing about an interrupt; "is not connected" is held back as connection noise.
 * An interrupt of the caller itself, such as a page that closes, skips this and stays silent.
 */
export function toldWhenLost<W extends { readonly environmentId: EnvironmentId }, A, E>(
  command: AtomCommand<W, A, E>,
  lost: MarkedText = [msg("The connection dropped before this finished.")],
): AtomCommand<W, A, E | EnvironmentRpcUnavailableError> {
  return {
    label: command.label,
    run: (registry, target) =>
      command.run(registry, target).pipe(
        Effect.catchCause((cause): Effect.Effect<never, E | EnvironmentRpcUnavailableError> => {
          const { environmentId } = target;
          if (isLostTransportCause(cause)) {
            return Effect.fail(
              new EnvironmentRpcUnavailableError({
                environmentId,
                outcomeUnknown: true,
                ...translatableMessage(...lost),
              }),
            );
          }
          const error = Cause.squash(cause);
          return isEnvironmentRpcUnavailable(error) && error.outcomeUnknown !== true
            ? Effect.fail(
                new EnvironmentRpcUnavailableError({
                  environmentId,
                  ...translatableMessage(msg("Reconnect to this environment and try again.")),
                }),
              )
            : Effect.failCause(cause);
        }),
      ),
  };
}
