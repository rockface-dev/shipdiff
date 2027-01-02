// The names the system keeps, changed where they are defined: a source file, the exact text that
// carries the name with its role, and the text it becomes. The build plugin applies them as it
// reads a module, so the source and upstream's tests keep upstream's text; fork/apply.ts checks at
// every sync that each text is still there. Why and how: fork/README.md, "Names the system keeps".

export interface Site {
  readonly from: string;
  readonly to: string;
  // How often `from` stands in the file, once when left out: exactly this often, or the sync and
  // the build stop. "some" is for a text whose spelling alone says what it is ("$HOME/.t3").
  readonly count?: number | "some";
}

type Count = Site["count"];
// A text alone becomes itself with our names for upstream's: `"t3-claude-login-"`, `"t3code-dev"`.
type Line = string | readonly [from: string, to: string, count?: Count];

const OURS: ReadonlyArray<readonly [string, string]> = [
  ["com.t3tools.t3code", "dev.shipdifferent.app"],
  ["T3Tools", "ShipDifferent"],
  ["T3Code", "ShipDiff"],
  ["t3code", "shipdiff"],
  ["t3", "shipdiff"],
];
const ours = (text: string) =>
  OURS.reduce((left, [upstream, name]) => left.replaceAll(upstream, name), text);
const same = (file: string, lines: ReadonlyArray<Line>) =>
  [
    file,
    lines.map((line): Site => {
      const [from, to, count] = typeof line === "string" ? [line, ours(line)] : line;
      return { from, to, ...(count === undefined ? {} : { count }) };
    }),
  ] as const;
// A line that sets a value for other people's scripts, and the same line with our name before it.
const beside = (line: string): Line => [
  line,
  `${line.replace(/T3(?:CODE)?_/, "SHIPDIFF_")}\n${line}`,
];
const often = (from: string, count: Count): Line => [from, ours(from), count];

const DESKTOP = "apps/desktop/src";
const SERVER = "apps/server/src";

// The screen-capture helpers and the other programs the app starts. Two apps with one name on the
// session bus, or one extension id, would act on each other's; the app claims `<window class>.SnapShot`
// there, so the window class is one of them (its other half: applyHelpers in fork/apply.ts).
const HELPERS = [
  same(`${DESKTOP}/app/DesktopEarlyElectronStartup.ts`, [
    [
      `isDevelopment ? "com.t3tools.T3Code.Development.desktop" : "com.t3tools.T3Code.desktop"`,
      `isDevelopment ? "dev.shipdifferent.ShipDiff.Development.desktop" : "dev.shipdifferent.ShipDiff.desktop"`,
    ],
  ]),
  same(`${DESKTOP}/snapShot/LinuxSnapShot.ts`, [
    [
      `const EXTENSION = "org.gnome.Shell.Extensions.T3SnapShot";`,
      `const EXTENSION = "org.gnome.Shell.Extensions.ShipDiffSnapShot";`,
    ],
    [
      `const EXTENSION_PATH = "/org/gnome/Shell/Extensions/T3SnapShot";`,
      `const EXTENSION_PATH = "/org/gnome/Shell/Extensions/ShipDiffSnapShot";`,
    ],
    ["const token = `t3_${", "const token = `shipdiff_${"],
  ]),
  same(`${DESKTOP}/snapShot/linuxCaptureSession.ts`, [
    [
      `NIRI_CAPTURE_PATH = "/com/t3tools/SnapShot";`,
      `NIRI_CAPTURE_PATH = "/dev/shipdifferent/SnapShot";`,
    ],
    [
      `NIRI_CAPTURE_INTERFACE = "com.t3tools.SnapShot";`,
      `NIRI_CAPTURE_INTERFACE = "dev.shipdifferent.SnapShot";`,
    ],
  ]),
  same(`${DESKTOP}/snapShot/KdeSnapShot.ts`, [
    [
      `KDE_CAPTURE_EXECUTABLE = "t3-kde-snap-shot";`,
      `KDE_CAPTURE_EXECUTABLE = "shipdiff-kde-snap-shot";`,
    ],
    [
      `DESKTOP_FILE = "com.t3tools.T3Code.KdeCapture.desktop";`,
      `DESKTOP_FILE = "dev.shipdifferent.ShipDiff.KdeCapture.desktop";`,
    ],
    [`MARKER = "X-T3Code-Capture-Helper=true";`, `MARKER = "X-ShipDiff-Capture-Helper=true";`],
  ]),
  same(`${DESKTOP}/snapShot/HyprlandSnapShot.ts`, [
    [
      `HYPRLAND_CAPTURE_EXECUTABLE = "t3-hyprland-snap-shot";`,
      `HYPRLAND_CAPTURE_EXECUTABLE = "shipdiff-hyprland-snap-shot";`,
    ],
  ]),
  same(`${DESKTOP}/snapShot/PortalCaptureShortcut.ts`, [
    ["const token = `t3_${", "const token = `shipdiff_${"],
    ["`t3_capture_${", "`shipdiff_capture_${"],
    [": `t3-snap-shot-${", ": `shipdiff-snap-shot-${"],
  ]),
  same(`${DESKTOP}/preview/BrowserImport/LinuxBrowserSecret.ts`, [
    [
      `const relative = environment.path.join("browser-secret", "t3-browser-secret");`,
      `const relative = environment.path.join("browser-secret", "shipdiff-browser-secret");`,
    ],
  ]),
  same(`${DESKTOP}/speech/AppleSpeech.ts`, [
    [
      `environment.path.join(environment.resourcesPath, "apple-speech", "t3-apple-speech")`,
      `environment.path.join(environment.resourcesPath, "apple-speech", "shipdiff-apple-speech")`,
    ],
  ]),
  // A checkout runs cargo's own output, under the crate's name; only the packaged copy is ours.
  same(`${DESKTOP}/backend/DesktopBackendConfiguration.ts`, [
    [
      `? [environment.path.join(environment.resourcesPath, "resource-monitor", binaryName)]`,
      `? [environment.path.join(environment.resourcesPath, "resource-monitor", binaryName.replace("t3-", "shipdiff-"))]`,
    ],
  ]),
  same(`${SERVER}/resourceTelemetry/ResourceMonitorBinary.ts`, [
    [
      `const executableName = binaryName(platform);`,
      `const executableName = binaryName(platform);\n  const shippedName = executableName.replace("t3-", "shipdiff-");`,
    ],
    [
      `"resource-monitor", platformKey, executableName)`,
      `"resource-monitor", platformKey, shippedName)`,
    ],
    [
      `path.resolve(import.meta.dirname, "resource-monitor", executableName)`,
      `path.resolve(import.meta.dirname, "resource-monitor", shippedName)`,
    ],
    [
      `path.resolve(import.meta.dirname, "../resource-monitor", executableName)`,
      `path.resolve(import.meta.dirname, "../resource-monitor", shippedName)`,
    ],
  ]),
];

// The home folder, the desktop app's profile, and every folder, file and pipe the program makes
// under a name of its own. A new install never looks at upstream's: each older place the app would
// have read is gone or is ours. Git's own names in a repository are not here.
const FOLDERS = [
  same(`${DESKTOP}/updates/DesktopUpdates.ts`, [
    "`${statePath}.t3.tmp`",
    // dpkg's list of a package's files, by the name our build gives the package.
    '"/var/lib/dpkg/info/t3code.list"',
  ]),
  same("packages/shared/src/devHome.ts", ['path.join(worktreePath, ".t3")']),
  same("packages/shared/src/managedPolicyFile.ts", [
    'yield* HostProcess.HomeDirectory,\n    ".t3",',
  ]),
  same("packages/shared/src/atomicWrite.ts", ['ATOMIC_WRITE_TEMP_PREFIX = "t3-write-"']),
  same("packages/shared/src/desktopAppControl.ts", [
    "pipe\\\\t3code-app-${",
    often("`t3code-${userKey}`", 2),
  ]),
  same("packages/ssh/src/auth.ts", [
    'SSH_ASKPASS_DIR_NAME = "t3code-ssh-askpass"',
    'prefix: "t3code-ssh-runtime-"',
  ]),
  // The home on the other computer, in the scripts that install and start a server there.
  same("packages/ssh/src/tunnel.ts", [often("$HOME/.t3", "some"), "$(readlink .t3)"]),

  same(`${DESKTOP}/app/DesktopStatePaths.ts`, ['input.joinPath(input.homeDirectory, ".t3")']),
  same(`${DESKTOP}/app/DesktopUserData.ts`, [
    [
      '{ current: "t3code-dev", legacy: "T3 Code (Dev)" }',
      '{ current: "shipdiff-dev", legacy: "shipdiff-dev" }',
    ],
    [
      '{ current: "t3code-v2", legacy: "T3 Code (Alpha)" }',
      '{ current: "shipdiff", legacy: "shipdiff" }',
    ],
    // On Windows the older profile's key file is not copied in: that profile is the official app's.
    ['if (input.platform !== "win32") return destinationPath;', "return destinationPath;"],
  ]),
  same(`${DESKTOP}/app/DesktopLegacyLocalStorage.ts`, [
    [
      'const V1_PROFILE_NAMES = ["T3 Code (Alpha)", "t3code"];',
      "const V1_PROFILE_NAMES: ReadonlyArray<string> = [];",
    ],
  ]),
  same(`${DESKTOP}/compileCache.ts`, ['NodePath.join(cacheRoot, "t3code", "compile-cache")']),
  same(`${DESKTOP}/wsl/DesktopWslEnvironment.ts`, [
    "$HOME/.t3/wsl-runtime",
    '".t3code-wsl-runtime-ready"',
    '".t3code-wsl-runtime-selected"',
  ]),
  same(`${DESKTOP}/wsl/wslCliCommand.ts`, ["$HOME/.t3}/wsl-runtime"]),
  same(`${DESKTOP}/wsl/DesktopWslServerTree.ts`, ['"t3code-wsl-server-tree.json"']),
  same(`${DESKTOP}/backend/DesktopBackendRecoveryDirectory.ts`, ['"t3code-backend-recovery"']),
  same(`${DESKTOP}/preview/BrowserImport/CookieDatabase.ts`, ['"t3code-cookie-import-"']),
  same(`${DESKTOP}/preview/BrowserSession.ts`, [
    // Before our first release: a later change signs people out of the sites they opened in it.
    '"persist:t3code-preview-"',
    '"t3code-preview-ephemeral-"',
    '"t3code-certificate-approvals.json"',
  ]),
  same(`${DESKTOP}/snapShot/DesktopSnapShot.ts`, [
    '"t3-snapshot-test-"',
    [
      `path.join(environment.resourcesPath, "mac-modifier-pair", "t3-mac-modifier-pair")`,
      `path.join(environment.resourcesPath, "mac-modifier-pair", "shipdiff-mac-modifier-pair")`,
    ],
  ]),
  same(`${DESKTOP}/snapShot/GnomeCaptureSetup.ts`, [
    '".t3-capture-install-"',
    'NodePath.join(dataHome, "t3code", "extension-backups")',
  ]),
  same(`${DESKTOP}/snapShot/KdeSnapShot.ts`, [
    'NodePath.join(paths.dataHome, "t3code",',
    '"t3-kde-capture-"',
    '"t3-kde-activate-"',
  ]),
  same(`${DESKTOP}/snapShot/HyprlandSnapShot.ts`, [
    'NodePath.join(paths.dataHome, "t3code",',
    '"t3-hyprland-capture-"',
  ]),
  same(`${DESKTOP}/snapShot/NiriSnapShot.ts`, ['"t3-niri-capture-"']),
  same(`${DESKTOP}/snapShot/CaptureShortcutConfig.ts`, [
    "`.t3-capture-${",
    ".t3-capture-backup-${",
  ]),

  same(`${SERVER}/os-jank.ts`, ['join(yield* HostProcess.HomeDirectory, ".t3")']),
  same(`${SERVER}/cli/browser.ts`, ['path.join(home, ".t3")']),
  same(`${SERVER}/device/SshDeviceHost.ts`, ["$HOME/.t3/device/hosts/"]),
  same(`${SERVER}/device/sshDevice.raw.cjs`, ['path.join(os.homedir(), ".t3", "device")']),
  same(`${SERVER}/workflows/Workflows.ts`, ["(~/.t3 by default)"]),
  // Agents' own session lists are shared by every app on the computer, so theirs is known too.
  same(`${SERVER}/project/AgentSessionScanner.ts`, [
    [
      'normalized.includes("/.t3/worktrees/")',
      'normalized.includes("/.shipdiff/worktrees/") ||\n    normalized.includes("/.t3/worktrees/")',
    ],
  ]),
  same(`${SERVER}/cliCompileCache.ts`, ['NodePath.join(cacheRoot, "t3code", "compile-cache")']),
  same(`${SERVER}/cloud/bootService.ts`, [
    'path.join(localAppData, "t3code",',
    [
      'path.join(homeDir, "Library", "Logs", "T3Code",',
      'path.join(homeDir, "Library", "Logs", "ShipDifferent",',
    ],
  ]),
  // The name of the desktop app in the account's list of devices, which Clerk reads from this header.
  same(`${DESKTOP}/window/RemoteRequestHeaders.ts`, [
    ["T3Code/${appVersion}", "ShipDifferent/${appVersion}"],
  ]),
  // The picture somebody saves from Wrapped.
  same("apps/web/src/components/wrapped/scene.ts", [
    ["`t3-code-wrapped-${", "`ship-different-wrapped-${"],
  ]),
  same(`${SERVER}/serviceLauncher.ts`, ['NodePath.win32.join(localAppData, "t3code",']),
  same(`${SERVER}/cloud/pinnedRuntime.ts`, ['"t3-runtime-archive"', 'prefix: ".t3-"']),
  same(`${SERVER}/terminal/browserCommand.ts`, ['"bin", "t3-browser"']),
  same(`${SERVER}/environmentTheme.ts`, ['".t3-theme-publish.lock"']),
  same(`${SERVER}/htmlRender/headlessChrome.ts`, ['prefix: "t3-html-preview-"']),
  same(`${SERVER}/device/DeviceHubOperations.ts`, ["mktemp -t t3-screenshot"]),
  same(`${SERVER}/git/GitManager.ts`, [often("`t3code-pr-body-${", 2)]),
  same(`${SERVER}/orchestration-v2/CheckpointRollbackService.ts`, ['prefix: ".t3-replaced-"']),
  same(`${SERVER}/peer/handoff/ThreadHandoff.ts`, ['prefix: "t3-handoff-"']),
  same(`${SERVER}/project/ProjectSetupScriptRunner.ts`, [".t3-setup-XXXXXXXX"]),
  same(`${SERVER}/speech/LocalSpeechSynthesis.ts`, [
    often('".t3-complete"', 2),
    'prefix: "t3-voice-"',
  ]),
  same(`${SERVER}/speech/postProcessing.ts`, ['prefix: "t3-voice-cleanup-"']),
  same(`${SERVER}/vcs/worktreeCheckoutCache.ts`, ["${target}.t3-${"]),
  same(`${SERVER}/vcs/GitVcsDriver.ts`, [
    // A restored worktree's unfinished copy, beside the worktree until a person removes it.
    'STAGED_RESTORE = ".t3-restore-"',
    'prefix: "t3-checkpoint-prep-"',
    'prefix: "tmp_objdir-t3-checkpoint-"',
    // The sweep of what a stopped capture left: it must look for ours, and leave another build's.
    'sharedObjects, "tmp_objdir-t3-checkpoint-"',
  ]),
  // Git's clean-up knows a crashed fetch's leftovers by "tmp_objdir-" and "tmp_", which stay.
  same(`${SERVER}/vcs/GitVcsDriverCore.ts`, [
    "prefix: `t3code-git-trace2-${",
    'prefix: "t3code-git-trace2-"',
    'prefix: "tmp_objdir-t3code-"',
    'prefix: "tmp_objdir-t3-status-"',
    "/tmp_t3code_",
    often('prefix: "t3code-commit-index-"', 3),
    'prefix: "t3code-review-indexes-"',
    "`t3code-review-index-${",
  ]),
  // The name of a copy, and the clean-up's pattern for one that a crash left: ours alone, as above.
  same(`${SERVER}/vcs/gitIndexRefreshCopy.ts`, [
    "`${indexPath}.t3-refresh-${",
    "/^index\\.t3-refresh(?:-",
  ]),
  same(`${SERVER}/provider/CodexManagedTokenBroker.ts`, [
    "pipe\\\\t3-token-${",
    'NodePath.join(parent, "t3-token-")',
  ]),
  same(`${SERVER}/provider/ClaudeAuth.ts`, ['prefix: "t3-claude-login-"']),
  same(`${SERVER}/provider/ClaudeProvider.ts`, ['prefix: "t3-claude-probe-"']),
  same(`${SERVER}/provider/antigravityUsageLimits.ts`, ['prefix: "t3-agy-usage-"']),
  same(`${SERVER}/provider/antigravityAuthSupport.ts`, [
    'prefix: "t3-skills-"',
    often('".t3-rule-copies.json"', 2),
  ]),
  same(`${SERVER}/provider/AntigravityInstallation.ts`, ['prefix: "t3-antigravity-validate-"']),
  same(`${SERVER}/provider/Drivers/AntigravityDriver.ts`, [
    '"t3-runtime-modes.json"',
    'prefix: "t3-antigravity-setup-"',
    'prefix: "t3-antigravity-login-"',
  ]),
  same(`${SERVER}/provider/providerMaintenanceRunner.ts`, ['prefix: "t3-homebrew-curl-"']),
  // providerMaintenanceCommandCoordinator.ts is not here: its folder "t3code-provider-updates" holds the
  // locks by which every app on the computer updates one codex or claude at a time, by itself never
  // under another app's working agent. With a name of ours, neither app would see the other's.
  same(`${SERVER}/textGeneration/AntigravityTextGeneration.ts`, ['prefix: "t3-antigravity-text-"']),
  same(`${SERVER}/textGeneration/ClaudeTextGeneration.ts`, ['prefix: "t3code-claude-settings-"']),
  same(`${SERVER}/textGeneration/CodexTextGeneration.ts`, ["prefix: `t3code-${prefix}-"]),
  same("packages/provider-muse/src/server/textGeneration.ts", ['prefix: "t3code-muse-text-"']),
  same("packages/provider-cursor/src/server/textGeneration.ts", [
    'prefix: "t3-cursor-text-"',
    'prefix: "t3-cursor-text-state-"',
  ]),
  same("packages/provider-acp-registry/src/server/textGeneration.ts", ['prefix: "t3-acp-text-"']),
  same("packages/provider-acp-registry/src/server/probe.ts", ['prefix: "t3-dsh-acp-probe-"']),
  same("packages/provider-pi/src/server/adapter.ts", [
    'prefix: "t3-pi-suggestion-"',
    'prefix: "t3-pi-compaction-"',
  ]),
  same("packages/secret-provider-onepassword/src/server/driver.ts", [
    'prefix: "t3code-op-inject-"',
  ]),
  same("packages/source-control-azure-devops/src/server/AzureDevOpsPullRequestCli.ts", [
    'prefix: "t3-azure-values-"',
    'prefix: "t3-azure-merge-"',
    'prefix: "t3-azure-blobs-"',
  ]),
  same("packages/source-control-azure-devops/src/server/AzureDevOpsIssueTracker.ts", [
    'prefix: "t3-azure-issue-"',
  ]),
  same("packages/source-control-github/src/server/githubStackRebase.ts", [
    'prefix: "t3-stack-rebase-"',
  ]),
];

// What a project's own scripts and its layout hook are started with: upstream's names, for which
// projects are written, and ours beside them, each pair from one value.
const PROJECT_SCRIPTS = [
  same("packages/shared/src/projectScripts.ts", [
    beside("    T3CODE_PROJECT_ROOT: input.project.cwd,"),
    beside("    env.T3CODE_WORKTREE_PATH = input.worktreePath;"),
  ]),
  same(`${SERVER}/workspace/TaskFolders.ts`, [
    beside("              T3_PROJECT_ROOT: taskFolder.projectRoot,"),
    beside("              T3_WORKTREE_ROOT: taskFolder.root,"),
    beside("              T3_WORKTREE_PROJECT_PATH: taskFolder.projectPath,"),
    beside("              T3_WORKTREE_BRANCH: branch,"),
    beside('              T3_WORKTREE_BASE: baseBranch ?? "",'),
    beside('              T3_WORKTREE_REPOSITORIES: repositories.join("\\n"),'),
  ]),
];

// What stays in a person's repository: branches, private refs, a branch's settings, commits. A
// branch of the official app's is still known as one an app made, and its private refs are still
// kept out of lists and checks: both apps may work in one repository. What a hand-off carries to
// another computer (refs/t3code/handoff, t3code/moved) is compared there, so it is not here.
const MAIL = "noreply@shipdifferent.dev";
const AUTHOR = "t3code@users.noreply.github.com";
const CHECKPOINTS = "refs/t3/orchestration-v2/checkpoints";
const GIT = [
  // Not here either: t3-merge-base and t3-merge-base-ref, the branch a worktree was cut from. With
  // names of ours, a pull request from the official app's worktree went to the wrong branch. What an
  // app notes about its own work there (t3-forget, t3-submodules-pending) or tidies up by
  // (t3-pull-request) is ours: neither app may act on what the other still does or uses.
  same("packages/contracts/src/settings.ts", [
    'branchNamePrefix: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("t3")))',
  ]),
  same("packages/shared/src/git.ts", [
    'export const WORKTREE_BRANCH_PREFIX = "t3";',
    ["`^(?:${WORKTREE_BRANCH_PREFIX}[-/]", "`^(?:(?:${WORKTREE_BRANCH_PREFIX}|t3)[-/]"],
  ]),
  same("packages/shared/src/paletteSearch.ts", [
    [
      "`^(?:(?:${WORKTREE_BRANCH_PREFIX}|t3code)/(?=\\\\S)|${WORKTREE_BRANCH_PREFIX}-(?=",
      "`^(?:(?:${WORKTREE_BRANCH_PREFIX}|t3|t3code)/(?=\\\\S)|(?:${WORKTREE_BRANCH_PREFIX}|t3)-(?=",
    ],
    ["`(^| )${WORKTREE_BRANCH_PREFIX}-(?=", "`(^| )(?:${WORKTREE_BRANCH_PREFIX}|t3)-(?="],
  ]),
  same(`${SERVER}/git/GitManager.ts`, [
    ["/^t3code[/-]pr-\\d+[/-]/u", "/^(?:shipdiff|t3code)[/-]pr-\\d+[/-]/u"],
    "`t3code/pr-${pullRequest.number}/${suffix}`",
    "`t3code-pr-${pullRequest.number}-${",
    "`branch.${branch}.t3-pull-request`",
  ]),
  same("packages/source-control-bitbucket/src/server/BitbucketApi.ts", ["`t3code/pr-${"]),
  same(
    "packages/source-control-bitbucket-data-center/src/server/BitbucketDataCenterSourceControlProvider.ts",
    ["`t3code/pr-${"],
  ),
  same("packages/source-control-bitbucket/src/shared/definition.ts", [".git t3code-pr-${"]),
  same(`${SERVER}/vcs/VcsDriver.ts`, [`CHECKPOINT_REFS_PREFIX = "${CHECKPOINTS}"`]),
  same(`${SERVER}/vcs/GitVcsDriver.ts`, [
    ['HEAD_MARK_TRAILER = "T3-Head-Moved-At"', 'HEAD_MARK_TRAILER = "ShipDiff-Head-Moved-At"'],
    [`GIT_AUTHOR_EMAIL: "${AUTHOR}"`, `GIT_AUTHOR_EMAIL: "${MAIL}"`, 2],
    [`GIT_COMMITTER_EMAIL: "${AUTHOR}"`, `GIT_COMMITTER_EMAIL: "${MAIL}"`, 2],
    'CHECKPOINT_INDEX_PREFIX = "t3-checkpoint-index-t"',
    'prefix: "t3-index-"',
  ]),
  same(`${SERVER}/vcs/checkpointCaptureIndex.ts`, ['DIRECTORY = "t3-checkpoint-indexes"']),
  same(`${SERVER}/vcs/GitVcsDriverCore.ts`, [
    [
      "  if (!stdout.includes(CHECKPOINT_REFS_PREFIX_SLASH)) {",
      `  const official = "${CHECKPOINTS}/";
  if (!stdout.includes(CHECKPOINT_REFS_PREFIX_SLASH) && !stdout.includes(official)) {`,
    ],
    [
      "if (spaceIndex !== -1 && line.slice(spaceIndex + 1).startsWith(CHECKPOINT_REFS_PREFIX_SLASH)) {",
      `const ref = line.slice(spaceIndex + 1);
    if (spaceIndex !== -1 && [CHECKPOINT_REFS_PREFIX_SLASH, official].some((own) => ref.startsWith(own))) {`,
    ],
    [
      "              `--exclude=${CHECKPOINT_REFS_PREFIX_SLASH}**`,",
      `              \`--exclude=\${CHECKPOINT_REFS_PREFIX_SLASH}**\`,
              "--exclude=${CHECKPOINTS}/**",`,
    ],
    "`t3-create-${",
    // Git keeps it as the reason of a worktree's lock. The second one finds what an older version of
    // the same app left.
    often("`t3-forget ${", 2),
    "`refs/t3/fetch-ref/${",
    '"refs/t3code/pre-refresh"',
    // On Windows the branch list asks Git for every folder of refs but the one of the checkpoints.
    [
      'const parents = ["refs", "refs/t3", "refs/t3/orchestration-v2"];',
      `const official = "${CHECKPOINTS}";
      const parents = ["refs", ...[CHECKPOINT_REFS_PREFIX, official].flatMap((ref) => [2, 3].map((end) => ref.split("/", end).join("/")))];`,
    ],
    [
      "if (parents.includes(ref) || ref === CHECKPOINT_REFS_PREFIX) continue;",
      "if (parents.includes(ref) || ref === CHECKPOINT_REFS_PREFIX || ref === official) continue;",
    ],
    [
      "        if (ref.startsWith(CHECKPOINT_REFS_PREFIX_SLASH)) continue;",
      "        if ([CHECKPOINT_REFS_PREFIX_SLASH, `${official}/`].some((own) => ref.startsWith(own))) continue;",
    ],
    [
      "if (parents.includes(prefix) || prefix === CHECKPOINT_REFS_PREFIX) return null;",
      "if (parents.includes(prefix) || prefix === CHECKPOINT_REFS_PREFIX || prefix === official) return null;",
    ],
  ]),
  same(`${SERVER}/vcs/worktreeRemoval.ts`, [
    ["  /^t3-create-[0-9a-f]{8}", "  /^(?:shipdiff|t3)-create-[0-9a-f]{8}"],
  ]),
  same(`${SERVER}/pullRequest/PullRequestReviewGuideService.ts`, ["`refs/t3/review-guide/${"]),
  same(`${SERVER}/storageCleanup.ts`, [
    [
      '            "--exclude=refs/t3/*",',
      '            "--exclude=refs/shipdiff/*",\n            "--exclude=refs/t3/*",',
    ],
    "`refs/t3/checkpoints/${",
    '["refs/t3/checkpoints/", "refs/t3/orchestration-v2/checkpoints/"]',
  ]),
  same(`${SERVER}/workspace/restoreMissingWorktree.ts`, ['"t3-submodules-pending"']),
  same(`${SERVER}/peer/handoff/HandoffGit.ts`, [
    [`GIT_AUTHOR_EMAIL: "${AUTHOR}"`, `GIT_AUTHOR_EMAIL: "${MAIL}"`],
    [`GIT_COMMITTER_EMAIL: "${AUTHOR}"`, `GIT_COMMITTER_EMAIL: "${MAIL}"`],
    'SUBMODULE_PROBE_BRANCH = "t3-handoff-init"',
    "`t3-handoff-index-${indexName}`",
    "`t3-handoff-index-${input.handoffId}`",
  ]),
  // Files that patches of ours add.
  same(`${SERVER}/checkpointing/restoreBeforeTurn.ts`, [
    [`GIT_AUTHOR_EMAIL: "${AUTHOR}"`, `GIT_AUTHOR_EMAIL: "${MAIL}"`],
    [`GIT_COMMITTER_EMAIL: "${AUTHOR}"`, `GIT_COMMITTER_EMAIL: "${MAIL}"`],
    "/t3-before-turn-`",
  ]),
  same(`${SERVER}/workspace/worktreeOnlyCommits.ts`, [
    [
      '          "--exclude=refs/t3/*",',
      '          "--exclude=refs/shipdiff/*",\n          "--exclude=refs/t3/*",',
    ],
  ]),
  same("packages/source-control-github/src/server/githubStackRebase.ts", [
    ['GIT_CONFIG_VALUE_2: "noreply@t3.codes"', `GIT_CONFIG_VALUE_2: "${MAIL}"`],
  ]),
];

// The link scheme, which is the desktop window's web address too (shipdiff://app). A link that a
// computer on upstream's build made is still read, and a sign-in may still return to the official
// app when that app asked for it. What the packages register: applyLinkScheme in fork/apply.ts.
const LINKS = [
  same(`${DESKTOP}/electron/ElectronProtocol.ts`, [
    'DESKTOP_PRODUCTION_SCHEME = "t3code"',
    'DESKTOP_DEVELOPMENT_SCHEME = "t3code-dev"',
  ]),
  same(`${SERVER}/httpCors.ts`, ['["t3code://app", "t3code-dev://app"]']),
  // The account window's page has its name in the address ("#/shipdiff-connect").
  same("apps/web/src/components/clerk/T3ConnectAccountPages.tsx", [
    'url: "t3-connect"',
    ["startPath: `/${page}`", 'startPath: `/${page.replace(/^t3-/, "shipdiff-")}`'],
  ]),
  same("packages/shared/src/remote.ts", [
    ["/^t3code(?:-[a-z]+)?:$/", "/^(?:shipdiff|t3code)(?:-[a-z]+)?:$/"],
    "`t3code://pair?${",
  ]),
  same("packages/shared/src/promptLinks.ts", [
    ["/^t3code(?:-[a-z]+)?:$/", "/^(?:shipdiff|t3code)(?:-[a-z]+)?:$/"],
    'scheme = "t3code"',
  ]),
  same("packages/shared/src/providerAuthReturnUrl.ts", [
    ['["t3code:", "t3code-dev:"]', '["shipdiff:", "shipdiff-dev:", "t3code:", "t3code-dev:"]'],
  ]),
  same("packages/shared/src/codexAuthHandoff.ts", [
    '`${development ? "t3code-dev" : "t3code"}://auth/codex`',
    '(development ? "t3code-dev:" : "t3code:")',
  ]),
];

// The tool server the app gives agents, and what the app's own programs call themselves to it. The
// tools' names go by a rule (tools.ts). Not `shipdiff`: agents' ways of writing a server before a
// tool are read loosely, and `shipdiff_thread_read` would pass for its tool `thread_read`. Threads
// that came from the official app keep its names, so what reads a name knows both.
const TOOL_SERVER = "ship-different";
const ANY_SERVER = "(?:t3[-_ ]?code|ship[-_ ]?different)";
// The part of a text that is the server's name, with our name for it.
const server = (text: string, count?: Count): Line => [
  text,
  text.replaceAll("t3-code", TOOL_SERVER).replaceAll("t3_code", "ship_different"),
  count,
];

const TOOLS = [
  same("packages/shared/src/t3McpToolPresentation.ts", [
    [
      '  "t3_code_direct",\n]);',
      `  "t3_code_direct",
  "ship-different",
  "ship_different",
  "ship-different-direct",
  "ship_different_direct",
]);`,
    ],
    [
      "const label = normalizeT3McpToolLabel(value);",
      `const label = normalizeT3McpToolLabel(value).replace(
    /(?<![A-Za-z0-9])t3_(?!code(?:_|$))(?=[a-z_]+$)/,
    "shipdiff_",
  );`,
    ],
    [
      "(?<server>t3[-_]code[-_]direct|t3-code|t3_code|t3code)",
      "(?<server>(?:t3[-_]code|ship[-_]different)[-_]direct|t3-code|t3_code|t3code|ship[-_]different)",
    ],
    ["/^(?:mcp[-_]{1,2})?t3[-_ ]?code(?:__", `/^(?:mcp[-_]{1,2})?${ANY_SERVER}(?:__`],
    ["/^t3-code-/i", "/^(?:t3-code|ship-different)-/i"],
  ]),
  same("packages/contracts/src/agentTools.ts", [
    [
      '  "t3-code-direct",\n]);',
      '  "t3-code-direct",\n  "ship-different",\n  "ship-different-direct",\n]);',
    ],
  ]),
  // One entry under a name that is reserved would have the whole settings file refused.
  same(`${SERVER}/serverSettings.ts`, [
    [
      "Object.entries(value).map(([name, entry]) => [name, readMcpServerSnippet(entry)])",
      `Object.entries(value)
            .filter(([name]) => !/^ship-different(?:-direct)?$/.test(name.trim()))
            .map(([name, entry]) => [name, readMcpServerSnippet(entry)])`,
    ],
  ]),
  same("packages/provider-acp/src/server/runtimeModel.ts", [
    ["t3[-_ ]?code", ANY_SERVER, 8],
    ["/^editor_t3_?code_", "/^editor_(?:t3_?code|ship_?different)_"],
    server('server: "t3-code"', 10),
  ]),
  same("packages/provider-acp/src/server/adapter.ts", [
    server('name: "t3-code",\n        command:'),
    server('{ type: "acp", name: "t3-code", serverId: "t3-code" }'),
    server('type: "http",\n              name: "t3-code"'),
  ]),
  same("packages/provider-acp/src/server/mcpOverAcpBridge.ts", [
    server('request.serverId !== "t3-code"'),
  ]),
  same("packages/provider-core/src/server/orchestrationInstructions.ts", [
    server("`mcp__t3-code__${tool}`"),
  ]),
  same("packages/provider-copilot/src/server/requests.ts", [server('T3_MCP_SERVER = "t3-code"')]),
  same("packages/provider-copilot/src/server/adapter.ts", [server('clientName: "t3-code"')]),
  same("packages/provider-cursor/src/server/approvals.ts", [server('T3_MCP_SERVER = "t3-code"')]),
  same("packages/provider-cursor/src/server/disabledSkills.ts", [
    server("`t3-code-disabled-skills:"),
  ]),
  same("packages/provider-cursor/src/server/requestContext.ts", [server('"t3-code-instructions"')]),
  same("packages/provider-cursor/src/server/adapter.ts", [
    // In marks, as a bare word in a sentence reads as the name the command's rule writes.
    ["allow the t3-code server", `allow the \`${TOOL_SERVER}\` server`],
  ]),
  same("packages/provider-muse/src/server/adapter.ts", [server('"t3-code": {')]),
  same("packages/provider-opencode/src/server/adapter.ts", [server('name: "t3-code"')]),
  // With the longest tool's name, 63 of the 64 letters a model takes.
  same("packages/provider-opencode/src/server/v2/adapter.ts", [
    [
      "`t3-code-${Hex.encode(digest).slice(0, 16)}`",
      `\`${TOOL_SERVER}-\${Hex.encode(digest).slice(0, 8)}\``,
    ],
    server('action: "t3-code-*"'),
    server('INSTRUCTIONS_KEY = "t3-code"'),
    server("`t3-code.${SEND_TO_USER_TOOL_NAME}`"),
    server("`t3-code.${HTML_RENDER_TOOL_NAME}`"),
  ]),
  same("packages/provider-pi/src/server/mcpExtension.ts", [
    ['name: "t3-pi-mcp"', 'name: "shipdiff-pi-mcp"'],
    server('"t3-code MCP unavailable: '),
    server("`t3-code MCP unavailable: "),
    server('"mcp__t3_code__"'),
    server('"mcp__t3-code__"', 7),
    server('"Same as mcp__t3-code__"'),
    server('"MCP tool t3-code/"'),
    server('server: "t3-code"'),
    server("sections.t3_code_orchestration"),
  ]),
  same(`${SERVER}/orchestration-v2/Adapters/AntigravityAdapter.ts`, [
    server('eagerMcpServers: ["t3-code"]'),
  ]),
  same(`${SERVER}/provider/acp/AntigravityAcpSupport.ts`, [
    server("/^Run mcp_t3-code_"),
    server('rawInput?.ServerName === "t3-code"'),
  ]),
  same(`${SERVER}/orchestration-v2/Adapters/ClaudeAdapter.ts`, [
    server('"mcp__t3-code__', "some"),
    server("`mcp__t3-code__${"),
    server('CLAUDE_T3_MCP_SERVER = "t3-code"'),
  ]),
  // A tool allowed for good is saved under upstream's name for the server: its apps read the
  // setting too, and refuse all settings over a name they do not know.
  same(`${SERVER}/orchestration-v2/Adapters/CodexAdapter.ts`, [
    server('CODEX_T3_MCP_SERVER = "t3-code"'),
    server('CODEX_T3_DIRECT_MCP_SERVER = "t3-code-direct"'),
    [
      "                    server,\n                    tool,\n                  }",
      `                    server: server === CODEX_T3_MCP_SERVER ? "t3-code" : "t3-code-direct",
                    tool,
                  }`,
    ],
    server("{ t3_code_workspace: {"),
  ]),
  same(`${SERVER}/provider/CodexDeveloperInstructions.ts`, [
    server("`t3_code_orchestration_${"),
    server("t3_code_runtime: {"),
    server("{ t3_code_tools: {"),
  ]),
  same(`${SERVER}/orchestration-v2/ProjectionStore.ts`, [
    ["|t3.widget.set)", "|(?:t3|shipdiff).widget.set)"],
  ]),
  same(`${SERVER}/feedback/FeedbackReport.ts`, [
    [
      "/^(?:mcp[-_]{1,2})?t3[-_]?code(?:[-_]direct)?",
      `/^(?:mcp[-_]{1,2})?${ANY_SERVER}(?:[-_]direct)?`,
    ],
    ["/^t3-code-/iu", "/^(?:t3-code|ship-different)-/iu"],
  ]),
  same(`${SERVER}/mcp/McpInvocationContext.ts`, [['"t3-thread-cli"', '"shipdiff-thread-cli"']]),
  same(`${SERVER}/mcp/AcpMcpStdioBridge.ts`, [
    ["`t3-cli-${", "`shipdiff-cli-${"],
    ['"t3-code-acp-cli"', '"shipdiff-acp-cli"'],
  ]),
  same(`${SERVER}/mcp/McpServerIcons.ts`, [server('name: "t3-code"')]),
  same("apps/web/src/components/chat/McpAppFrame.tsx", [server("`t3-code/${APP_VERSION}`")]),
  same("packages/client-runtime/src/mcpApps/host.ts", [server('hostInfo: { name: "t3-code"')]),
];

// A linked computer may run the official app or an older release of ours: a call to it names the tool
// as those do, and so does its call to us, so our server answers both names and lists its own. Two
// refusals name a tool and are compared by the caller: we know them in both spellings, and give an
// older caller its own. No other text is changed: it may quote a thread's id or a branch.
const LINKED = [
  same(`${SERVER}/peer/PeerMcpClient.ts`, [
    ['name: "t3code-peer"', 'name: "shipdiff-peer"'],
    [
      "params: { name: input.tool, arguments",
      'params: { name: input.tool.replace(/^shipdiff_/, "t3_"), arguments',
    ],
  ]),
  same(`${SERVER}/peer/PeerForwarding.ts`, [
    ["for tool 't3_thread_read': ", "for tool '(?:t3|shipdiff)_thread_read': "],
  ]),
  same(`${SERVER}/peer/handoff/ThreadHandoff.ts`, [
    ["tool 't3_thread_import': Unknown", "tool '(?:t3|shipdiff)_thread_import': Unknown"],
    [
      'const NOT_PENDING = "The file must be a pending upload from t3_attachment_prepare_upload.";',
      "const NOT_PENDING =\n  /^The file must be a pending upload from (?:t3|shipdiff)_attachment_prepare_upload\\.$/;",
    ],
    ["message === NOT_PENDING", "NOT_PENDING.test(message)"],
    ["probe.failure.message !== NOT_PENDING", "!NOT_PENDING.test(probe.failure.message)"],
    [
      'reply.failure.message ===\n            "The file must be a pending upload from t3_attachment_prepare_upload."',
      "NOT_PENDING.test(reply.failure.message)",
    ],
  ]),
  // The label of a linked computer's session begins with the app's name, either app's.
  same("packages/client-runtime/src/accessMatrix.ts", [
    [
      "  const label = session.client.label;",
      "  const label = session.client.label?.replace(/^T\\u0033 Code \\u00B7 /, LINKED_MACHINE_PREFIX);",
    ],
  ]),
  // The calls that end a turn without work, in a thread of either app.
  same("packages/shared/src/turnFoldReplies.ts", [
    ["|t3_background_wait|", "|(?:t3|shipdiff)_background_wait|"],
    ["|t3_preview_close|", "|(?:t3|shipdiff)_preview_close|"],
    ["|t3_thread_organize)$/i", "|(?:t3|shipdiff)_thread_organize)$/i"],
  ]),
  same(`${SERVER}/peer/PeerClientPairing.ts`, [
    ["      : caller.label;", '      : caller.label.replace(/^T\\u0033 Code \\u00B7 /, "");'],
  ]),
  same(`${SERVER}/mcp/McpHttpServer.ts`, [
    server('clientInfo: { name: "t3-code"'),
    [
      "/** Tool analytics must never include IDs, prompts or free text. */",
      `/** Every tool of ours is also answered under the official app's name for it. */
const inOfficialNames = (text: string) =>
  text.replace(
    /^(Invalid parameters for tool ')shipdiff_|("The file must be a pending upload from )shipdiff_(?=attachment_prepare_upload\\.")/,
    "$1$2t3_",
  );
const answeringBothNames = (server: McpServer.McpServer["Service"]) =>
  McpServer.McpServer.of({
    ...server,
    addTool: (options) => {
      const { name } = options.tool;
      const added = server.addTool(options);
      if (!name.startsWith("shipdiff_")) return added;
      const tool = new McpSchema.Tool({ ...options.tool, name: name.replace("shipdiff_", "t3_") });
      // Who calls by that name compares two refusals with its own: the first's text, and a string
      // in the second's JSON.
      const handle: typeof options.handle = (payload) =>
        options.handle(payload).pipe(
          Effect.map((result) =>
            "isError" in result && result.isError === true
              ? new McpSchema.CallToolResult({
                  ...result,
                  content: result.content.map((part) =>
                    part.type === "text" ? { ...part, text: inOfficialNames(part.text) } : part,
                  ),
                })
              : result,
          ),
          Effect.mapError((error) =>
            isMcpInvalidParams(error)
              ? new McpSchema.InvalidParams({ message: inOfficialNames(error.message) })
              : error,
          ),
        );
      return Effect.andThen(added, server.addTool({ ...options, tool, handle }));
    },
  });
const isOfficialName = (tool: string) => tool.startsWith("t3_");

/** Tool analytics must never include IDs, prompts or free text. */`,
    ],
    [
      `    const server = yield* McpServer.McpServer;
    const analytics = yield* Effect.serviceOption(AnalyticsService.AnalyticsService);
    if (Option.isNone(analytics)) return yield* registration;`,
      `    const server = answeringBothNames(yield* McpServer.McpServer);
    const analytics = yield* Effect.serviceOption(AnalyticsService.AnalyticsService);
    if (Option.isNone(analytics)) {
      return yield* registration.pipe(Effect.provideService(McpServer.McpServer, server));
    }`,
    ],
    [
      "server.tools.map(({ tool }) => tool.name)",
      "server.tools.map(({ tool }) => tool.name).filter((name) => !isOfficialName(name))",
    ],
    [
      "server.tools.map(({ tool, annotations }) => ({",
      "server.tools.filter(({ tool }) => !isOfficialName(tool.name)).map(({ tool, annotations }) => ({",
    ],
    [
      '      if (method !== "tools/list") return true;',
      '      if (method !== "tools/list") return true;\n      if (isOfficialName(target)) return false;',
    ],
  ]),
];

// What the app calls itself to the services of git hosts, which ask only for a name.
const USER_AGENT = '"user-agent": "t3code"';
const SERVICES = [
  "github/src/server/GitHubAppSignIn",
  "github/src/server/GitHubRequestPolicy",
  "github/src/server/gitHubMediaFetch",
  "github/src/server/gitHubPullRequestEvents",
  "gitcafe/src/server/GitCafeApi",
  "tanstack-source/src/server/TanStackSourceApi",
  "tanstack-source/src/server/tanStackSourceEvents",
  "tanstack-source/src/server/tanStackSourceMediaFetch",
].map((file) => same(`packages/source-control-${file}.ts`, [USER_AGENT]));

// The command's name where it is a value: the program's file, its launchers on PATH, the processes'
// name, and the scripts and patterns that find them. In sentences: command.ts. npm's own names (the
// package "t3" and what npm installed) stay, as we publish nothing there.
const COMMAND = [
  // Terminals show this instead of the name of the runtime.
  same(`${SERVER}/bin.ts`, ['"/proc/self/comm", "t3"']),
  same(`${SERVER}/binCli.ts`, ['["t3", "connect"]', 'commandPath: ["t3"]', 'Command.make("t3", {']),
  same(`${SERVER}/cliVersion.ts`, ["\\x1b[1mt3\\x1b[0m"]),
  same(`${SERVER}/cli/install.ts`, [
    "A t3.cmd cannot",
    often('windows ? "t3.cmd" : "t3"', 2),
    'path.join(dir, "t3")',
    '["t3.cmd", "t3.exe"] : ["t3"]',
  ]),
  same(`${SERVER}/cli/invocation.ts`, ["[^/]+\\/t3$/", 'resolveCommandPath("t3")']),
  same(`${SERVER}/cli/uninstall.ts`, [
    'platform === "win32" ? "t3.cmd" : "t3"',
    [
      "so it was installed by npm or built from source. Remove it the same way (`npm uninstall -g t3`, or delete the checkout).",
      "so it was built from source. Delete the checkout to remove it.",
    ],
  ]),
  same(`${SERVER}/cli/update.ts`, ['["t3", "update"]', often('"t3.cmd"', 2)]),
  same(`${SERVER}/cloud/pinnedRuntime.ts`, [
    'platform === "win32" ? "t3.exe" : "t3"',
    "/^t3(?:\\.exe)?$/i",
    'directory || ".", "t3")',
    '".local", "bin"),\n        "t3",',
    'platform === "win32" ? "t3.cmd" : "t3"',
    'prefix: ".t3-"',
    "Could not patch the installed t3;",
  ]),
  same(`${SERVER}/cloud/serviceLauncherClient.ts`, [
    often('"t3.cmd"', 3),
    'path.join(installBinDir, "t3")',
    'path.join(directory || cwd, "t3")',
    'path.basename(launcher) === "t3"',
  ]),
  // The launcher that runs is known by its file's path. Read under upstream's name, ours would
  // never be found, and every remote update would be refused.
  same(`${SERVER}/cloud/servicePreflight.ts`, [
    "~/.local/bin/t3 service install",
    "which -a t3\\`",
    "[\\\\/]t3(?:\\.exe)?(?: \\(deleted\\))?$/i",
    "|launcher)\\/t3$/",
    '"/runtime/launcher/t3"',
    "/launcher\\/t3$/",
  ]),
  same(`${SERVER}/serviceLauncher.ts`, [
    'process.platform === "win32" ? "t3.exe" : "t3"',
    "([\\\\/]t3)",
    "([\\\\/]t3<\\/string>",
    '([\\\\/]t3\\.exe"',
    "launcher[\\\\/]t3<\\/string>",
  ]),
  same(`${SERVER}/feedback/FeedbackReport.ts`, ['  "t3",\n']),
  same(`${SERVER}/triage/triagePrompt.ts`, [
    [
      "\\`npx t3 triage\\` runs whatever \\`t3\\` npm resolves, while the user may",
      "\\`t3 triage\\` runs the \\`t3\\` that is on PATH, while the user may",
    ],
    ["\\`npx t3 serve\\` in a terminal", "\\`t3 serve\\` in a terminal"],
  ]),
  // sudo looks for programs in the system's folders only.
  same(`${SERVER}/preview/ServerBrowserStream.ts`, [
    ['"sudo t3 browser setup"', `'sudo "$(command -v shipdiff)" browser setup'`],
  ]),
  same("packages/client-runtime/src/preview/serverBrowserStream.ts", [
    ['"sudo t3 browser setup"', `'sudo "$(command -v shipdiff)" browser setup'`],
  ]),
  same(`${DESKTOP}/app/DesktopCliCommand.ts`, [
    often('path.join(directory, "t3")', 5),
    '["t3.cmd", "t3.exe"] : ["t3"]',
  ]),
  same(`${DESKTOP}/app/DesktopCliShim.ts`, ['=== "win32" ? "t3.cmd" : "t3"']),
  same(`${DESKTOP}/backend/DesktopBackendConfiguration.ts`, ["${runtime.linuxAppRoot}/t3`"]),
  same(`${DESKTOP}/wsl/DesktopWslEnvironment.ts`, [often('"$1/t3"', 3)]),
  same(`${DESKTOP}/wsl/wslCliCommand.ts`, [
    '"$runtime_dir/t3"',
    often('"$local_bin/t3"', 2),
    often('"$home_bin/t3"', 2),
    often('"$entry/t3"', 2),
    '\\"${entry%/}/t3\\"',
    often('"$dir/t3"', 6),
  ]),
  same("packages/ssh/src/tunnel.ts", [often('"$T3_RUNTIME_DIR/t3"', 3), '"$T3_STAGING/t3"']),
];

const BROWSER = "shipdiff-chrome-headless-shell";

// What the system calls the app beyond its package (packageNames in fork/apply.ts): the background
// service, the slices and scopes agents run in, the managed policy, the AppArmor profile, the
// names in a process list and in a terminal.
const SYSTEM = [
  same(`${SERVER}/cloud/bootService.ts`, [
    'const BOOT_SERVICE_NAME = "t3code";',
    'BOOT_SERVICE_LAUNCHD_LABEL = "com.t3tools.t3code.service"',
    "systemctl --user status t3code.service",
  ]),
  same(`${SERVER}/cloud/serviceProtection.ts`, ['"90-t3code-protect.conf"']),
  same(`${SERVER}/cli/update.ts`, ['includes("/t3code.service")']),
  same(`${SERVER}/serviceLauncher.ts`, ["=> `t3code-${domain}-${userName}`"]),
  same(`${SERVER}/process/agentScope.ts`, [
    '"app-t3code-agents.slice"',
    '"app-t3code.slice"',
    "`app-t3code-agents-${hash}.slice`",
    often("`t3code-${name}-${", 2),
    'startsWith("t3code-")',
    "/^t3code-(.+)-[0-9a-f]{8}\\.scope$/",
    '"t3-agent"',
  ]),
  same("packages/shared/src/AgentScope.ts", [often('"t3-agent"', 2)]),
  same(`${SERVER}/orchestration-v2/Adapters/ClaudeStdio.ts`, ['"t3-mcp"']),
  same(`${SERVER}/orchestration-v2/Adapters/ClaudeAdapter.ts`, ['"t3-claude"']),
  same("packages/shared/src/managedPolicyFile.ts", [
    '"/Library/Application Support/T3Code/policy.json"',
    '"C:\\\\Program Files\\\\T3Code\\\\policy.json"',
    '"/etc/t3code/policy.json"',
    '"/Library/Managed Preferences/com.t3tools.t3code.plist"',
    '"SOFTWARE\\\\Policies\\\\T3Tools\\\\T3Code"',
  ]),
  // "ShipDiff" alone is how the brand table writes a name in a sentence, so no id here is that.
  same(`${SERVER}/policy/policyTemplates.ts`, [
    ['<parentCategory ref="T3Code" />', '<parentCategory ref="ShipDifferent" />'],
    ['<supportedOn ref="SUPPORTED_T3Code" />', '<supportedOn ref="SUPPORTED_ShipDifferent" />'],
    '<target prefix="t3code" namespace="T3Tools.Policies.T3Code" />',
    [
      '<definition name="SUPPORTED_T3Code" displayName="$(string.SUPPORTED_T3Code)" />',
      '<definition name="SUPPORTED_ShipDifferent" displayName="$(string.SUPPORTED_ShipDifferent)" />',
    ],
    [
      '<category name="T3Code" displayName="$(string.T3Code)" />',
      '<category name="ShipDifferent" displayName="$(string.ShipDifferent)" />',
    ],
    ['["T3Code", ', '["ShipDifferent", '],
    ['["SUPPORTED_T3Code", ', '["SUPPORTED_ShipDifferent", '],
    "`com.t3tools.t3code.policy.${",
    '"com.t3tools.t3code"',
    "`com.t3tools.t3code.policy`",
  ]),
  same(`${SERVER}/cli/policy.ts`, ['"t3code.admx"', '"t3code.adml"', "t3code.mobileconfig"]),
  same(`${SERVER}/preview/PreviewBrowserHost.ts`, [
    '"/etc/apparmor.d/t3-chrome-headless-shell"',
    // The profile holds for every program under this path, so the browser's folder is ours too.
    [
      "profile t3-chrome-headless-shell /**/tools/chrome-headless-shell/",
      `profile ${BROWSER} /**/tools/${BROWSER}/`,
    ],
    "<local/t3-chrome-headless-shell>",
  ]),
  same(`${SERVER}/preview/PreviewBrowser.ts`, [
    ['"tools",\n    "chrome-headless-shell",', `"tools",\n    "${BROWSER}",`],
  ]),
  same(`${SERVER}/cli/browser.ts`, [
    ['"tools", "chrome-headless-shell")', `"tools", "${BROWSER}")`],
  ]),
  same(`${SERVER}/terminal/Manager.ts`, ['TERM_PROGRAM = "t3code"']),
  // The shell that starts the app again on X11.
  same(`${DESKTOP}/app/DesktopWaylandOutputWorker.ts`, ['"t3code",\n        process.env.APPIMAGE']),
  same(`${DESKTOP}/app/DesktopLinuxUrlHandler.ts`, ['.replace(/\\.desktop$/u, ""), "t3code")']),
  // The sample project in the appearance settings' previews.
  same("packages/client-runtime/src/threadRowPreviewThreads.ts", [
    'project("preview-project-app", "t3code",',
  ]),
  same("apps/web/src/components/settings/SettingsFontPreviews.tsx", ["\\x1b[1;36mt3code\\x1b[0m"]),
];

// No setting of the program's own environment reaches a terminal, and no credential of an earlier
// session reaches an agent: none of ours, and none of the official app's, from one of whose
// terminals or sessions ours may have been started.
// The families of names the official app gives a session's credentials.
const CREDENTIALS = "T3_(?:ACP|MCP|PI|SSH_AUTH)";
const INHERITED = [
  same(`${SERVER}/terminal/Manager.ts`, [
    [
      'if (normalizedKey.startsWith("T3CODE_")) {',
      `if (/^(?:SHIPDIFF|T3CODE|${CREDENTIALS})_/.test(normalizedKey)) {`,
    ],
  ]),
  same("packages/provider-acp/src/server/clientTerminals.ts", [
    [
      `                !name.toUpperCase().startsWith("T3_ACP_MCP_") &&
                name.toUpperCase() !== "T3CODE_THREAD_ID",`,
      `                !/^(?:T3_ACP_MCP|${CREDENTIALS})_|^(?:SHIPDIFF|T3CODE)_THREAD_ID$/i.test(name),`,
    ],
  ]),
  same("packages/provider-pi/src/server/mcpInjection.ts", [
    [
      "  delete environment[T3_PI_MCP_EXTENSION_PATH_ENV];",
      `  delete environment[T3_PI_MCP_EXTENSION_PATH_ENV];
  for (const name of Object.keys(environment)) {
    if (/^${CREDENTIALS}_/i.test(name)) delete environment[name];
  }`,
    ],
  ]),
];

// The port a server, the desktop app and a remote computer try first. With upstream's, a computer
// that has both programs lost one of the two at every start (seen on 25 December 2026, four boots of
// four): each looks for a free port, both find the same one, and the second to take it ends. 4773 is
// in a range that IANA lists as unassigned.
const PORT = [
  same(`${SERVER}/config.ts`, [["DEFAULT_PORT = 3773", "DEFAULT_PORT = 4773"]]),
  same(`${DESKTOP}/app/DesktopApp.ts`, [
    ["DEFAULT_DESKTOP_BACKEND_PORT = 3773", "DEFAULT_DESKTOP_BACKEND_PORT = 4773"],
  ]),
  same("packages/ssh/src/tunnel.ts", [
    ["DEFAULT_REMOTE_PORT = 3773", "DEFAULT_REMOTE_PORT = 4773"],
  ]),
];

// The pink theme has the name of upstream's other product. Its id stays: saved settings hold it.
const THEMES = [
  same("packages/shared/src/themePalettes.ts", [['label: "T3 Chat"', 'label: "Rose"']]),
];

export const SITES: ReadonlyMap<string, ReadonlyArray<Site>> = (() => {
  const files = new Map<string, ReadonlyArray<Site>>();
  for (const [file, sites] of [
    ...HELPERS,
    ...FOLDERS,
    ...PROJECT_SCRIPTS,
    ...INHERITED,
    ...SYSTEM,
    ...GIT,
    ...LINKS,
    ...TOOLS,
    ...LINKED,
    ...SERVICES,
    ...COMMAND,
    ...PORT,
    ...THEMES,
  ]) {
    files.set(file, [...(files.get(file) ?? []), ...sites]);
  }
  return files;
})();

export const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A file that a build embeds as text, and so never reads as a module, with our names. */
export function embeddedText(file: string, text: string): string {
  const result = applySites(file, text);
  if (result.problems.length > 0) throw new Error(`fork-brand: ${result.problems.join("; ")}`);
  return result.text;
}

/**
 * `text`, the content of `file` (its path from the top of the repository), with our names; and one
 * message for each site that is not there as often as it must be. `added`: those of the messages
 * whose site is there more often, because upstream wrote its text once more.
 */
export function applySites(
  file: string,
  text: string,
  sites: ReadonlyMap<string, ReadonlyArray<Site>> = SITES,
): {
  readonly text: string;
  readonly problems: ReadonlyArray<string>;
  readonly added: ReadonlyArray<string>;
} {
  const here = sites.get(file) ?? [];
  if (here.length === 0) return { text, problems: [], added: [] };
  const byFrom = new Map(here.map((site) => [site.from, site.to]));
  const found = new Map<string, number>();
  // Longest first, in one pass: no text is changed twice, and one inside another never wins.
  const pattern = [...byFrom.keys()]
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join("|");
  const next = text.replace(new RegExp(pattern, "g"), (match) => {
    found.set(match, (found.get(match) ?? 0) + 1);
    return byFrom.get(match) ?? match;
  });
  const problems: Array<string> = [];
  const added: Array<string> = [];
  for (const { from, count = 1 } of here) {
    const times = found.get(from) ?? 0;
    if (count === "some" ? times > 0 : times === count) continue;
    const problem = `${file}: expected ${count} of ${JSON.stringify(from)} (fork/brand/sites.ts), found ${times}`;
    problems.push(problem);
    if (count !== "some" && times > count) added.push(problem);
  }
  return { text: next, problems, added };
}

/** Each match of a pattern, with up to thirty characters of its line before it. */
export function matchesInLine(text: string, pattern: RegExp): ReadonlyArray<string> {
  return Array.from(text.matchAll(pattern), (match) => {
    const before = text.slice(Math.max(0, match.index - 30), match.index);
    return before.slice(before.lastIndexOf("\n") + 1) + match[0];
  });
}

// The command line's archive by upstream's name, known by what follows "t3-", because code holds other
// things called "t3-" and a value: a version (written out, its first number shorter than a year), a
// platform and an architecture, or any value and an archive's ending.
const VALUE = "[$%<{]+[^\\s\"'`]*?";
const ARCHITECTURE = `(?:x64|x86_64|amd64|arm64|aarch64|universal|${VALUE}(?:[Aa]rch|ARCH))`;
const ARCHIVE_ENDING = "\\.(?:tar\\.gz|tgz|zip)(?![A-Za-z0-9])";
export const DOWNLOAD_NAME = `(?<![\\w-])t3-(?=${[
  "\\d{1,3}\\.\\d+\\.\\d+(?!\\d)",
  "[$%<{]+\\w*(?:[Vv]ersion|VERSION)",
  `(?:linux|darwin|win32|windows|macos|mac|win|[$%<{]+\\w*(?:[Pp]latform|PLATFORM)\\w*[}>%]*)-${ARCHITECTURE}`,
  `[^\\s"'\`]{0,80}?${ARCHIVE_ENDING}`,
  `["'\`]\\s*\\+(?:\\s*\\w*(?:[Vv]ersion|VERSION)|.{0,80}?${ARCHIVE_ENDING})`,
].join("|")})`;

/** Each place in `text` that still writes a download by upstream's name, in any language's text. */
export const downloadNamesLeft = (text: string) =>
  matchesInLine(text, new RegExp(`${DOWNLOAD_NAME}.{0,40}`, "g"));

/**
 * What a table's lines may miss: a second place that knows our program, its service or our folders
 * in git's store by upstream's name. That code runs, and never finds ours. Each match, with what
 * stands before it. npm's folders are upstream's own.
 */
export function programNamesLeft(text: string): ReadonlyArray<string> {
  const left =
    /(?:(?<!\bnode_modules)[\\/\]]t3(?:\\?\.(?:exe|cmd))?(?![\w./\\-])|t3code\.service|tmp_objdir-t3)/g;
  return matchesInLine(text, left);
}

/**
 * A name of two words with an element's border between them, as in `<strong>T3</strong> Code`. A build
 * knows the name in one piece only: it renames the first word alone and leaves the second. The audit
 * of a build cannot see that, since what is left there is no name of upstream's.
 */
export function cutNames(
  text: string,
  names: ReadonlyArray<{ readonly upstream: string }>,
): ReadonlyArray<string> {
  const gap = String.raw`(?:\s|&nbsp;|\{["'] ["']\}|</?[A-Za-z][^<>]*>)*`;
  const border = String.raw`(?:&nbsp;|\{["'] ["']\}|</?[A-Za-z][^<>]*>)`;
  const cut = names
    .map(({ upstream }) => upstream.split(" ").map(escapeRegExp))
    .filter((words) => words.length > 1)
    .map((words) => words.join(`${gap}${border}${gap}`));
  const whole = `(?<![A-Za-z0-9_$])(?:${cut.join("|")})(?![A-Za-z0-9_$])`;
  return matchesInLine(text, new RegExp(whole, "g"));
}
