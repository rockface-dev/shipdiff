import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";

import { deleteSelectedThreadEntries } from "./Sidebar.logic";

const unavailable = (outcome: { readonly outcomeUnknown?: true }) =>
  AsyncResult.failure(
    Cause.fail(
      new EnvironmentRpcUnavailableError({
        environmentId: EnvironmentId.make("environment"),
        message: "The computer is not reached.",
        ...outcome,
      }),
    ),
  );
const lostReply = () => unavailable({ outcomeUnknown: true });
const refused = AsyncResult.failure(Cause.fail(new Error("Refused.")));

it("tells of a refusal first, then of a computer that is not connected, then of a lost reply", async () => {
  const lost = lostReply();
  const failureOf = async (...results: ReadonlyArray<typeof lost | typeof refused>) => {
    const outcome = await deleteSelectedThreadEntries({
      entries: results.map((result, index) => ({ threadKey: String(index), result })),
      delete: async ({ result }) => result,
    });
    return outcome.firstFailure;
  };
  expect(await failureOf(lost, refused, lostReply())).toBe(refused);
  expect(await failureOf(refused, lost)).toBe(refused);
  expect(await failureOf(lost, lostReply())).toBe(lost);
  // Three computers: one whose reply was lost, one that is not connected, one that refuses.
  const notConnected = unavailable({});
  expect(await failureOf(lost, notConnected, refused)).toBe(refused);
  expect(await failureOf(notConnected, refused, lost)).toBe(refused);
  expect(await failureOf(lost, notConnected, unavailable({}))).toBe(notConnected);
});
