import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { sayWhenSilent } from "./say-when-silent";

const refused = Cause.fail(new Error("The disk is full."));
const offline = Cause.fail(
  new EnvironmentRpcUnavailableError({ environmentId: "mac", message: "Mac is not connected." }),
);
const alert = vi.fn();
const fail = (label: string, cause: Cause.Cause<Error>, signal?: AbortSignal) =>
  sayWhenSilent(label, AsyncResult.failure(cause), signal, alert);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  alert.mockClear();
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

it("says that a press failed, and why when the reason is for people", async () => {
  await fail("enableWorkflows beta update", refused);
  await fail("merge thread back", offline);
  await fail("work locally", Cause.interrupt());
  await fail("terminal clear", Cause.die(new TypeError("x is undefined")));
  expect(alert.mock.calls).toEqual([
    ["Could not save settings", "The disk is full."],
    ["Something went wrong", "Reconnect to this environment and try again."],
    ["The connection dropped before this finished.", undefined],
    ["Something went wrong", "An error occurred."],
  ]);
});

it("says it once when ten fail together, and again for a later press", async () => {
  await Promise.all(Array.from({ length: 10 }, () => fail("project name update", offline)));
  expect(alert).toHaveBeenCalledOnce();
  vi.runAllTimers();
  await fail("project name update", offline);
  expect(alert).toHaveBeenCalledTimes(2);
});

it("stays silent for a screen that speaks itself, and for a cancelled press", async () => {
  await fail("environment settings update", refused);
  await fail("save GitHub token", refused);
  await fail("merge thread back", Cause.interrupt(), AbortSignal.abort());
  expect(alert).not.toHaveBeenCalled();
});
