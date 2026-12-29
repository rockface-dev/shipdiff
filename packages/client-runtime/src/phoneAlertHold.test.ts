import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { phoneAlertHoldAway } from "./phoneAlertHold.ts";

const environment = (
  label: string,
  phase: "connected" | "offline",
  capabilities: Record<string, boolean> | null,
  enabled = true,
) => ({
  environmentId: EnvironmentId.make(label),
  label,
  connection: { phase },
  entry: { enabled } as EnvironmentPresentation["entry"],
  serverConfig:
    capabilities === null
      ? null
      : ({ environment: { capabilities } } as unknown as EnvironmentPresentation["serverConfig"]),
});

it("names the computers that are away and may alert phones", () => {
  const alerts = { agentActivityPublishing: true, phoneAlertHold: true };
  const away = phoneAlertHoldAway([
    environment("here", "connected", alerts),
    environment("went to sleep", "offline", alerts),
    environment("never reached", "offline", null),
    environment("sends no alerts", "offline", { ...alerts, agentActivityPublishing: false }),
    environment("switched off in the list", "offline", alerts, false),
  ]);
  expect(away.map(({ environment: { label }, reason }) => [label, reason(mSource)])).toEqual([
    ["went to sleep", "The environment is not connected."],
    ["never reached", "The environment is not connected."],
  ]);
});
