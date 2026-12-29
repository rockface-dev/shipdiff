import type { ScopedSettingsTarget } from "@t3tools/client-runtime/state/scoped-server-settings";
import { DEFAULT_UNIFIED_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import { type M, msg } from "gt-react";

import { hasChangedBackgroundActivitySettings } from "./SettingsPanels.logic";
import type { ResolvedSettingsScope } from "./settingsScope";
import { sameSnoozePresets } from "./SnoozePresetsSettings";

type IsChanged = (settings: ServerSettings) => boolean;

const changed =
  (key: keyof ServerSettings): IsChanged =>
  (settings) =>
    !Equal.equals(settings[key] ?? null, DEFAULT_UNIFIED_SETTINGS[key] ?? null);

/** The settings among the restored ones that a computer keeps, for every device that uses it. */
const KEPT_BY_COMPUTER: ReadonlyArray<readonly [label: string, isChanged: IsChanged]> = [
  [msg("Auto-settle inactive threads"), changed("sidebarAutoSettleAfterDays")],
  [msg("Keep threads with a PR"), changed("sidebarAutoSettleKeepPullRequests")],
  [msg("Auto-settle merged threads"), changed("sidebarAutoSettleOnMerge")],
  [msg("Resume after usage limits"), changed("autoResumeLimitedThreads")],
  [msg("Snooze until limits reset"), changed("snoozeLimitedThreads")],
  [
    msg("Snooze options"),
    ({ snoozePresets }) =>
      !sameSnoozePresets(snoozePresets, DEFAULT_UNIFIED_SETTINGS.snoozePresets),
  ],
  [msg("Response streaming"), changed("responseStreamingMode")],
  [msg("Provider update checks"), changed("enableProviderUpdateChecks")],
  [msg("Continue threads after restarts"), changed("continueThreadsAfterServerUpdate")],
  [msg("Background activity"), hasChangedBackgroundActivitySettings],
  [msg("Keep awake while agents work"), changed("keepAwakeWhileAgentsWork")],
  [msg("New thread mode"), changed("defaultThreadEnvMode")],
  [msg("New worktrees start from remote"), changed("newWorktreesStartFromOrigin")],
  [msg("Projects folder"), changed("addProjectBaseDirectory")],
  [msg("Clone into host folders"), changed("ghqCloneLayout")],
  [msg("Text generation model"), changed("textGenerationModelSelection")],
  [msg("Thread title instructions"), changed("threadTitleInstructions")],
  [msg("Agent browser access"), changed("enableAgentBrowserAccess")],
];

/**
 * What "Restore device defaults" does beyond this device, as lines for its question. The page shows
 * one computer's settings, and the restore writes to every one in `targets`.
 */
export function restoreReachLines(
  targets: ReadonlyArray<Pick<ScopedSettingsTarget, "settings">>,
  scope: Pick<ResolvedSettingsScope, "kind">,
  m: M,
): string[] {
  // A project has no such settings of its own, and the restore leaves the computer's alone there.
  if (scope.kind !== "all" && scope.kind !== "environment") return [];
  const reset = KEPT_BY_COMPUTER.filter(([, isChanged]) =>
    targets.some(({ settings }) => isChanged(settings)),
  );
  if (reset.length === 0) return [];
  const labels = reset.map(([label]) => m(label)).join(", ");
  return [
    `${m(msg("Reset on the connected computers too, for all your devices:"))} ${labels}`,
    ...(targets.some(({ settings }) => settings.threadTitleInstructions !== "")
      ? [m(msg("Your text in “Thread title instructions” will be deleted."))]
      : []),
  ];
}
