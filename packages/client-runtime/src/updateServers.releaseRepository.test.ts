import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CLI_RELEASE_REPOSITORY } from "@t3tools/shared/cliRelease";
import { expect, it } from "vite-plus/test";

import { findServerUpdates, type UpdatableMachine } from "./updateServers.ts";

function machine(label: string, releaseRepository: string | undefined): UpdatableMachine {
  return {
    environmentId: EnvironmentId.make(label),
    label,
    serverConfig: {
      environment: {
        serverVersion: "2.0.0",
        ...(releaseRepository === undefined ? {} : { releaseRepository }),
        capabilities: { repositoryIdentity: true, serverSelfUpdate: "boot-service" },
      } as NonNullable<UpdatableMachine["serverConfig"]>["environment"],
    },
    connected: true,
    canMaintain: true,
    updateState: { status: "idle" },
  };
}

it('offers the phone\'s "Update all" only for servers that install our releases', async () => {
  const { plan, issues } = await findServerUpdates(
    [
      machine("ours", CLI_RELEASE_REPOSITORY),
      machine("other", "example/other"),
      machine("official", undefined),
    ],
    { findUpdate: async () => "2.1.0", errorText: String },
  );
  expect(plan.map(({ label }) => label)).toEqual(["ours"]);
  expect(issues).toEqual([
    { label: "other", reason: "update T3 Code on that machine" },
    { label: "official", reason: "update T3 Code on that machine" },
  ]);
});
