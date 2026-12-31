import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { clampManagedRuntimeMode } from "@t3tools/contracts/managedPolicy";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ModelListSource } from "@t3tools/shared/listedModels";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import { msg } from "gt-i18n";

/** Said beside every mode in which an agent can ask: nobody may be there to answer a task's run. */
export const SCHEDULED_TASK_WAITS_NOTE = msg(
  "If the agent asks, the run waits for your answer, even at night.",
);

/**
 * What a task's own threads may do: the mode picked for it, else (`null`) the one a new thread of
 * its project starts with. A company's ceiling lowers both. The strictest until settings are here.
 */
export function scheduledTaskAccess(
  picked: RuntimeMode | null,
  source: ModelListSource | null,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null | undefined,
  instanceId?: string,
): RuntimeMode {
  if (!source) return picked ?? "approval-required";
  const allowed = (mode: RuntimeMode) =>
    clampManagedRuntimeMode(source.managedPolicy, mode) ?? mode;
  if (picked !== null) return allowed(picked);
  const mode = allowed(
    resolveProjectSettings(source.settings, project?.id ?? null, project).settings
      .defaultRuntimeMode,
  );
  const offered = source.providers.find(
    (provider) => provider.instanceId === instanceId,
  )?.supportedRuntimeModes;
  return !offered?.length || offered.includes(mode) ? mode : "approval-required";
}
