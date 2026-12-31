import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useGT, useMessages } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import {
  RUNTIME_MODE_CHOICES,
  runtimeModeChoicesForSupportedModes,
  withManagedRuntimeModeLimits,
} from "../threads/thread-settings-options";
import { SettingsSelectRow } from "./components/SettingsSelectRow";

const labelOf = (mode: RuntimeMode) =>
  RUNTIME_MODE_CHOICES.find((choice) => choice.mode === mode)?.label ?? mode;

/** Whether a run can stop to ask. A provider without the mode runs supervised. */
export const scheduledTaskAsks = (
  mode: RuntimeMode,
  supportedModes: ReadonlyArray<RuntimeMode> | undefined,
) =>
  mode !== "full-access" ||
  !runtimeModeChoicesForSupportedModes(supportedModes).some((choice) => choice.mode === mode);

/** Which permission a task's runs have, with the choice "Default permissions" offers. */
export function ScheduledTaskPermissionRow(props: {
  readonly mode: RuntimeMode;
  readonly supportedModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly policy: ManagedPolicySummary | undefined;
  readonly disabled: boolean;
  readonly onPick: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const choices = withManagedRuntimeModeLimits(
    runtimeModeChoicesForSupportedModes(props.supportedModes),
    [props.policy],
    m,
  );
  return (
    <SettingsSelectRow
      borderTop
      label={gt`Permissions`}
      value={m(labelOf(props.mode))}
      disabled={props.disabled}
      actions={choices.map((choice) => ({
        id: choice.mode,
        title: m(choice.label),
        subtitle: choice.disabledReason ?? m(choice.description),
        state: choice.mode === props.mode ? "on" : "off",
        attributes: { disabled: choice.disabledReason !== undefined },
      }))}
      onSelect={(id) => {
        const choice = choices.find(({ mode }) => mode === id);
        if (choice) props.onPick(choice.mode);
      }}
    />
  );
}

/** For the list: the permission of a task that starts its own threads. */
export function ScheduledTaskPermissionLabel({ mode }: { readonly mode: RuntimeMode }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Text className="text-sm text-foreground-muted" numberOfLines={1}>
      {gt`Permissions`} · {m(labelOf(mode))}
    </Text>
  );
}
