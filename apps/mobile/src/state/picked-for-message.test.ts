import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { namedModel, pickedForMessage } from "./picked-for-message";

const own = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const other = { instanceId: ProviderInstanceId.make("claude_work"), model: "claude-opus-5-5" };

describe("what a queued message says about its thread's settings", () => {
  it("carries a pick, a stand-in for an unusable model, and otherwise nothing", () => {
    expect(pickedForMessage({}, { modelSelection: own }, own)).toEqual({});
    expect(pickedForMessage({ modelSelection: other }, { modelSelection: own }, other)).toEqual({
      modelSelection: other,
    });
    expect(pickedForMessage({ runtimeMode: "auto" }, { modelSelection: own }, own)).toEqual({
      runtimeMode: "auto",
    });
    expect(pickedForMessage({}, { modelSelection: own }, other)).toEqual({ modelSelection: other });
  });

  it("names a model to the server only when the message carries one", () => {
    expect(namedModel({}, own)).toEqual({});
    expect(namedModel({ modelSelection: own }, other)).toEqual({ modelSelection: other });
  });
});
