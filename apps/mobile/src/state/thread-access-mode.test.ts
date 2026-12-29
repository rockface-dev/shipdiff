import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_RUNTIME_MODE, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { sayWhenSilent } from "./say-when-silent";
import { type QueuedThreadMessage, resolveQueuedThreadSettings } from "./thread-outbox-model";

const mode = (picked: RuntimeMode | undefined, thread: RuntimeMode, kept?: RuntimeMode) =>
  resolveQueuedThreadSettings({ runtimeMode: picked } as QueuedThreadMessage, {
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: thread,
    nextRuntimeMode: kept,
    interactionMode: "default",
  }).runtimeMode;

it("sends a stored message with its old access mode only where that is stricter", () => {
  expect(mode("full-access", "approval-required")).toBe("approval-required");
  expect(mode("auto", "auto-accept-edits")).toBe("auto-accept-edits");
  expect(mode("approval-required", "full-access")).toBe("approval-required");
  expect(mode(undefined, "full-access")).toBe("full-access");
  // A new task has no thread to compare with; its stand-in must not hold its mode down.
  expect(mode("full-access", DEFAULT_RUNTIME_MODE)).toBe("full-access");
  expect(mode("auto", DEFAULT_RUNTIME_MODE)).toBe("auto");
});

it("does not take back a stricter mode the server keeps for the next message", () => {
  expect(mode("auto", "full-access", "approval-required")).toBe("approval-required");
  expect(mode(undefined, "full-access", "approval-required")).toBe("approval-required");
  expect(mode("approval-required", "full-access", "auto")).toBe("approval-required");
});

it("says why a picked access mode is not saved", async () => {
  const alert = vi.fn();
  const refused = AsyncResult.failure(Cause.fail(new Error("Stop the current turn.")));
  await sayWhenSilent("save permission settings", refused, undefined, alert);
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Could not save settings",
    "Stop the current turn.",
  );
});
