import { SCHEDULED_TASK_WAITS_NOTE } from "@t3tools/client-runtime/scheduled-task-access";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { chosenRuntimeMode } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useGT, useMessages } from "gt-react";

import { useQuietThreadShellSelector } from "../../state/entities";
import { useManagedPolicy } from "../../state/managedPolicy";
import {
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
  runtimeModeConfig,
} from "../chat/runtimeModeConfig";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const shellMode = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : chosenRuntimeMode(shell);

/** Which permission a task's runs have, with the choice "Default permissions" offers. */
export function ScheduledTaskPermission(props: {
  readonly mode: RuntimeMode;
  readonly supportedModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly environmentId: EnvironmentId;
  /** Runs in an existing thread have that thread's permission, so it is shown and locked. */
  readonly threadId: string;
  readonly disabled: boolean;
  readonly onPick: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const bound = props.threadId !== "";
  const threadMode = useQuietThreadShellSelector(
    bound ? scopeThreadRef(props.environmentId, props.threadId as ThreadId) : null,
    shellMode,
  );
  const policy = useManagedPolicy(props.environmentId);
  const mode = bound ? threadMode : props.mode;
  // The list can leave an old thread out; the task's own mode would be the wrong one to name.
  if (mode === null) return null;
  const { modes } = resolveCompatibleRuntimeMode(mode, props.supportedModes);
  const { icon: Icon, label } = runtimeModeConfig[mode];
  // A provider without the mode runs supervised.
  const asks = mode !== "full-access" || !modes.includes(mode);
  return (
    <div className="space-y-1.5">
      <Label htmlFor="scheduled-task-permissions">{gt`Permissions`}</Label>
      <Select
        value={mode}
        disabled={props.disabled || bound}
        onValueChange={(value) => {
          if (value) props.onPick(value);
        }}
      >
        <SelectTrigger
          size="sm"
          id="scheduled-task-permissions"
          aria-describedby={asks ? "scheduled-task-permissions-note" : undefined}
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <SelectValue>{messages(label)}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {resolveRuntimeModeOptions(modes, policy, messages).map((option) => (
            <SelectItem
              key={option.mode}
              value={option.mode}
              disabled={option.disabledReason !== undefined}
              className="min-w-64"
            >
              <div className="grid gap-0.5">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <option.icon className="size-3.5 shrink-0 text-muted-foreground" />
                  {option.label}
                </span>
                <span className="text-xs leading-4 text-muted-foreground">
                  {option.disabledReason ?? option.description}
                </span>
              </div>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {asks ? (
        <p id="scheduled-task-permissions-note" className="text-xs text-muted-foreground">
          {messages(SCHEDULED_TASK_WAITS_NOTE)}
        </p>
      ) : null}
    </div>
  );
}

/** For the list: the permission of a task that starts its own threads. */
export function ScheduledTaskPermissionLabel({ mode }: { readonly mode: RuntimeMode }) {
  const gt = useGT();
  const label = useMessages()(runtimeModeConfig[mode].label);
  return <span>{gt`Permissions: ${{ label }}`}</span>;
}
