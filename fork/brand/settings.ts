// The settings: every environment variable of upstream's that a person, the system or one of the
// program's processes sets, and our name for it. The build plugin renames them wherever they stand
// in a built file, so the programs and the files they write for each other stay in step. Why and
// how: fork/README.md, "Names the system keeps".

export interface SettingName {
  readonly upstream: string;
  readonly ours: string;
  // The first part of many names ("T3CODE_"); without it, the whole name.
  readonly prefix?: boolean;
  // What may follow a prefix and is no setting of ours to rename.
  readonly not?: ReadonlyArray<string>;
  // A tool's name (tools.ts), which agents write behind its server's: "mcp__<server>__<tool>".
  readonly afterServer?: boolean;
}

// What a project's own scripts and layout hook are started with. Projects are written for
// upstream's names, so these stay, and ours are set beside them (sites.ts).
const CARRIED = [
  "PROJECT_ROOT",
  "WORKTREE_PATH",
  "WORKTREE_ROOT",
  "WORKTREE_PROJECT_PATH",
  "WORKTREE_BRANCH",
  "WORKTREE_BASE",
  "WORKTREE_REPOSITORIES",
];

// Most words that begin with "T3_" are names in code, so its settings are listed one by one.
const SHORT = [
  "BOOT_SERVICE_UNIT",
  "CAPTAIN",
  "MCP_BEARER_TOKEN",
  "MCP_BROWSER_TOOLS",
  "MCP_URL",
  "PATH",
  "PI_CACHE_SESSION_ID",
  "PI_MCP_EXTENSION_PATH",
  "PI_RUNTIME_MODE",
  "SERVICE_LAUNCHER_CONTEXT",
  "SET",
  "SSH_AUTH_SECRET",
  "UNINSTALL_CONHOST",
  "UNINSTALL_PING",
  "UNINSTALL_RUNTIME",
];

export const settingNames = (ours: string): ReadonlyArray<SettingName> => [
  { upstream: "T3CODE_", ours, prefix: true, not: CARRIED },
  { upstream: "T3_ACP_", ours: `${ours}ACP_`, prefix: true },
  ...SHORT.map((name) => ({ upstream: `T3_${name}`, ours: `${ours}${name}` })),
];

// Where a setting's name may start: after anything but a letter, a digit or "_" ("$T3CODE_HOME",
// "env.T3CODE_HOME", never "__T3CODE_ENV_"), or right after the escape of a space or a break in a
// text, whose last character is no letter of the text.
const START = String.raw`(?:(?<![A-Za-z0-9_])|(?<=(?<!\\)(?:\\\\)*\\(?:[nrtvf]|u00[aA]0|u20[0-9A-Fa-f]{2}|x[aA]0|x20)))`;
const AFTER_SERVER = `(?:${START}|(?<=[A-Za-z0-9]__))`;
const WORD_END = "(?![A-Za-z0-9_])";

/** `spelling` (upstream's or ours) of `name` as a pattern that finds it where it is a setting. */
export function settingPattern(name: SettingName, spelling: string): string {
  const start = name.afterServer === true ? AFTER_SERVER : START;
  if (name.prefix !== true) return `${start}${spelling}${WORD_END}`;
  const not = name.not === undefined ? "" : `(?!(?:${name.not.join("|")})${WORD_END})`;
  return `${start}${spelling}${not}`;
}

/** A file that no build reads as a module, with our names for the settings (or for `names`). */
export const renameSettings = (text: string, ours: string) => renameWords(text, settingNames(ours));

export function renameWords(text: string, names: ReadonlyArray<SettingName>): string {
  const pattern = names.map((name) => settingPattern(name, name.upstream)).join("|");
  const byUpstream = new Map(names.map((name) => [name.upstream, name.ours]));
  return text.replace(new RegExp(pattern, "g"), (match) => byUpstream.get(match) ?? match);
}
