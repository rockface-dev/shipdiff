// The table for the phone app as fork/pipeline/phone-steps.sh prepares it: its native project, its
// settings and its code, bundled as text. Why and how: fork/README.md, "The audit".
import { AUDIT_LINES, type AuditLine, type AuditNameLine } from "./audit-table.ts";

// What the other builds hold as well, for the same reader and the same reason.
const SHARED = new Set([
  "workspace-packages",
  "peer-link-software-id",
  "tool-server-name",
  "telemetry-names",
  "t3-chat-link-code-names",
  "t3-chat-link-paths",
  "t3-chat-name",
  "upstream-npm-field",
  "icon-kinds",
  "local-branch-names",
  "upstream-github-app",
  "t3-chat-theme-id",
  "stock-theme-id",
  "link-scheme",
  "code-constants",
  "project-file-schema-address",
  "layout-hook-values",
  "sparse-checkout-example",
  "upstream-site-links",
  "code-identifiers",
  "storage-keys",
  "settings-project-scripts",
]);
const phone = { artifacts: ["phone"], decision: "stays, for now", later: "stays" } as const;

export const PHONE_LINES: ReadonlyArray<AuditLine> = [
  {
    ...phone,
    id: "phone-sample-data",
    text: /https?:\/\/[a-z0-9-]+(?:\.hel1)?\.t3\.sh|wss:\/\/[a-z-]+\.t3\.sh|projectId:"t3code",id:"offline-launch-checklist"|(?:repository|scope):"pingdotgg\/t3code"|`https:\/\/github\.com\/pingdotgg\/t3code\/(?:pull|issues)\/\$/,
    reader: "program",
    use: "made-up computers and threads for upstream's pictures of the app; only a build made for those pictures shows them",
  },
  {
    ...phone,
    id: "phone-licence-source",
    text: /sourceUrl:"https:\/\/github\.com\/pingdotgg\/t3code"/,
    reader: "person",
    use: "where upstream's source is, beside its licence in the app's list of licences",
  },
  {
    ...phone,
    id: "phone-lint-comments",
    text: /oxlint-disable-next-line t3code\/no-untranslated-copy/,
    reader: "program",
    use: "comments in the widgets' code, which the app hands the Home Screen as it was written",
  },
  {
    ...phone,
    id: "phone-github-app",
    text: /appName:"T3 Code for GitHub"/,
    reader: "theirs",
    use: "the name of upstream's app at GitHub, which a person sees there as well",
  },
  {
    ...phone,
    id: "phone-attribution",
    text: /"t3code"===[$\w.]+|===[$\w.]+\.creationSource\?"t3code":/,
    reader: "program",
    use: "the value the code gives a message that the server wrote; the words shown for it are ours",
  },
  {
    ...phone,
    id: "phone-theme-ids",
    text: /"t3-chat"(?:!==?|===?)[$\w]+|id:"t3-chat"|"material-you"===[$\w]+\?"t3-code"|[$\w]+&&"t3-code"!==[$\w]+/,
    reader: "program",
    use: "the ids of two themes, as the settings keep them; their names on the screen are others",
  },
  {
    ...phone,
    id: "phone-icon-kinds",
    text: /logo:"t3-code"|"t3-code"===[$\w.]+\.icon/,
    reader: "program",
    use: "the kind of picture beside one of our own tools: ours is drawn for it",
  },
  {
    ...phone,
    id: "phone-server-ids",
    text: /new Set\(\["t3-code","t3_code","t3code","t3-code-direct","t3_code_direct"/,
    reader: "other build",
    use: "the names of the tool server in what earlier and official builds wrote, read beside ours",
    decision: "beside ours",
    later: "both",
  },
  {
    ...phone,
    id: "phone-page-messages",
    text: /"(?:navigated|unlinked)"===[$\w]+\.t3(?![A-Za-z0-9])|e\.data\.t3!==/,
    reader: "program",
    use: "a field of the messages between the app and a tool's page inside it",
  },
  {
    ...phone,
    id: "phone-storage-keys",
    text: /[`"]t3code\.(?:cloud|preferences|agent-awareness|recent-thread-shortcuts|analytics|connection-catalog|connections|permission-update|voice)[a-z0-9.-]*[`"]|[`"]t3code-client\.db[`"]/,
    reader: "program",
    use: "keys in the app's own storage on the phone, which no other app can read and which outlive a version",
  },
  {
    ...phone,
    id: "phone-run-symbols",
    text: /[`"]t3code\.mobile\.launchSettled[`"]|[`"]__T3_DEBUG__[`"]/,
    reader: "program",
    use: "names of values the app's code shares within one run",
  },
  {
    ...phone,
    id: "phone-link-scheme",
    text: /[`"]t3code:[`"],\s*[`"]t3code-dev:[`"],\s*[`"]t3code-preview:[`"]/,
    reader: "other build",
    use: "the schemes of a pairing code made by a computer on the official build, which is read as ours is",
    decision: "beside ours",
    later: "both",
  },
  {
    ...phone,
    id: "phone-code-constants",
    text: /(?<![A-Za-z0-9])T3_(?:WORDMARK_PATH|CONNECT_NAME|TOOLS_TITLE|MCP_TOOL_NAMES|CODE_(?:(?:DARK|LIGHT)_THEME_COLORS|BRAND_MARK_SOURCE))(?![A-Z0-9_])/,
    reader: "program",
    use: "names of constants in the source, which the modules of this bundle ask each other for",
  },
  {
    ...phone,
    id: "phone-theme-styles",
    text: /(?:__uniwind-theme-)?t3-chat-(?:light|dark)/,
    reader: "program",
    use: "the names of a theme's two sets of colours in the app's styles",
  },
  {
    ...phone,
    id: "phone-licence",
    text: /name:"T3 Code",noticeText:|Copyright \(c\) \d{4} T3 Tools/,
    reader: "person",
    use: "upstream's own licence in the app's list of licences: whose work this is, which the licence asks every copy to say",
  },
  {
    ...phone,
    id: "phone-podfile-notes",
    files: /^ios\/Podfile$/,
    text: /# t3code: repair cached CocoaPods UUID allocation|"T3Code: reset CocoaPods UUID allocator/,
    reader: "program",
    use: "a comment and a line in the build's log, from a build step of upstream's; not in the app",
  },
  ...AUDIT_LINES.filter((line) => SHARED.has(line.id)).map((line) => ({
    ...line,
    artifacts: phone.artifacts,
  })),
];

export const PHONE_NAME_LINES: ReadonlyArray<AuditNameLine> = [
  {
    ...phone,
    id: "phone-mark-asset",
    path: /^ios\/ExpoWidgetsTarget\/Assets\.xcassets\/T3Mark\.imageset(?:\/T3Mark\.svg)?$/,
    reader: "program",
    use: "the name by which the widgets ask for the picture of our mark",
  },
];
