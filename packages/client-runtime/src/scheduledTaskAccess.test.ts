import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";

import { scheduledTaskAccess } from "./scheduledTaskAccess.ts";

const project = { id: ProjectId.make("project") };
const own = { id: ProjectId.make("own") };
const source = (defaultRuntimeMode: RuntimeMode, maxRuntimeMode?: RuntimeMode) =>
  ({
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      defaultRuntimeMode,
      projectSettingsOverrides: { [own.id]: { defaultRuntimeMode: "auto" } },
    },
    providers: [
      { instanceId: "some", supportedRuntimeModes: ["approval-required", "full-access"] },
      { instanceId: "all" },
    ],
    ...(maxRuntimeMode && {
      managedPolicy: { organization: "Example", lockedSettings: [], limits: { maxRuntimeMode } },
    }),
  }) as unknown as ServerConfig;

describe("scheduledTaskAccess", () => {
  it("takes the default of the task's project until a mode is picked", () => {
    const supervised = source("approval-required");
    expect(scheduledTaskAccess(null, supervised, project)).toBe("approval-required");
    expect(scheduledTaskAccess(null, supervised, own)).toBe("auto");
    expect(scheduledTaskAccess(null, source("full-access"), project)).toBe("full-access");
    expect(scheduledTaskAccess("full-access", supervised, project)).toBe("full-access");
  });

  it("stays within a company's ceiling, picked or not", () => {
    const capped = source("full-access", "auto-accept-edits");
    expect(scheduledTaskAccess(null, capped, project)).toBe("auto-accept-edits");
    expect(scheduledTaskAccess("full-access", capped, project)).toBe("auto-accept-edits");
    expect(scheduledTaskAccess("approval-required", capped, project)).toBe("approval-required");
  });

  it("is supervised while the settings are not here", () => {
    expect(scheduledTaskAccess(null, null, project)).toBe("approval-required");
    expect(scheduledTaskAccess("auto", null, project)).toBe("auto");
  });

  it("names Supervised where the provider lacks the default, and leaves a picked mode", () => {
    const auto = source("auto");
    expect(scheduledTaskAccess(null, auto, project, "some")).toBe("approval-required");
    expect(scheduledTaskAccess(null, auto, project, "all")).toBe("auto");
    expect(scheduledTaskAccess("auto", auto, project, "some")).toBe("auto");
  });
});
