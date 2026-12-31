import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { expect, it } from "vite-plus/test";

import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import { failureAlert } from "./failureAlert.ts";

const alertOf = (outcome: { readonly outcomeUnknown?: true }) =>
  failureAlert(
    {
      cause: Cause.fail(
        new EnvironmentRpcUnavailableError({
          environmentId: EnvironmentId.make("environment"),
          message: "The connection dropped.",
          ...outcome,
        }),
      ),
    },
    "Could not rename thread",
    "The connection dropped.",
  );

it("leaves out that a command failed when only its reply was lost", () => {
  expect(alertOf({ outcomeUnknown: true })).toEqual(["The connection dropped.", ""]);
  expect(alertOf({})).toEqual(["Could not rename thread", "The connection dropped."]);
});
