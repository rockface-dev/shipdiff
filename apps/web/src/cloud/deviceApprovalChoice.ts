import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { useState } from "react";

import { usePrimaryManagedPolicy } from "~/state/managedPolicy";

/**
 * The set-up window's answer to "Require approval for new devices": yes, until the person says no.
 * Nothing may be saved for a session that may not change it, or where a policy locks it: the
 * refused save would keep the person on this step.
 */
export function useDeviceApprovalChoice(canChange: boolean) {
  const [chosen, setChosen] = useState(true);
  const policy = usePrimaryManagedPolicy();
  const managedBy = isManagedSettingPath(policy, "requireConnectDeviceApproval")
    ? policy?.organization
    : undefined;
  return [canChange && managedBy === undefined && chosen, setChosen, managedBy] as const;
}
