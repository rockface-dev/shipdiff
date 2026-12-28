import { providerInstanceName } from "@t3tools/client-runtime/provider-instance-settings";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";

import { useManagedPolicy } from "../../state/managedPolicy";
import { Button } from "../ui/button";
import { ProviderTitleIcon } from "./ProviderInstanceParts";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** An agent this build cannot run (leftOutDrivers.ts in apps/server): why, and nothing to turn on. */
export function ProviderLeftOutDetail({
  environmentId,
  instanceId,
  instance,
  badgeText,
  reason,
  onReset,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly badgeText: string | undefined;
  readonly reason: string | undefined;
  /** Undefined when nothing was set up. */
  readonly onReset: (() => void) | undefined;
}) {
  const gt = useGT();
  const policy = useManagedPolicy(environmentId);
  // As in ProviderInstanceDetail.tsx: what an organization keeps is not removed here.
  const locked =
    policy !== undefined && isManagedSettingPath(policy, `providerInstances.${instanceId}`);
  return (
    <>
      <header className="flex items-center gap-3 px-3 sm:px-4">
        <ProviderTitleIcon instance={instance} badgeText={badgeText} />
        <h2 dir="auto" className="min-w-0 truncate text-base font-semibold text-foreground">
          {providerInstanceName(instance)}
        </h2>
      </header>
      <SettingsSection title={gt`Account`} hideTitle>
        <SettingsRow
          title={gt({ context: "provider status" })`Unavailable`}
          description={reason}
          control={
            onReset && !locked ? (
              <Button size="sm" variant="outline" onClick={onReset}>
                <T>Remove provider</T>
              </Button>
            ) : undefined
          }
        />
      </SettingsSection>
    </>
  );
}
