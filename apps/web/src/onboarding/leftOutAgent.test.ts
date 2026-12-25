import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import { groupWelcomeAgents } from "./welcomePage.logic";

// As the server lists an agent it cannot run (unavailableProviderSnapshot.ts in apps/server).
const unavailable = (driver: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  displayName: driver,
  enabled: false,
  installed: false,
  version: null,
  status: "error",
  auth: { status: "unknown" },
  checkedAt: "2026-12-27T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  availability: "unavailable",
  unavailableReason: "This build does not include it.",
});

it("leaves the agent our builds do not hold off a new user's first page, and no other", () => {
  const { found, available } = groupWelcomeAgents(
    [unavailable("cursor"), unavailable("kiro")],
    undefined,
    (provider) => provider.driver,
    () => true,
  );
  expect([...found, ...available].map((provider) => provider.driver)).toEqual(["kiro"]);
});
