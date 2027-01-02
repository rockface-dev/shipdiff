// oxlint-disable effecttsgo/node-builtin-import -- Plain Node tests of plain Node tooling: no Effect runtime.
// Tests of the names the system keeps (sites.ts) and of the plugin's use of them.
// Run: node --test fork/brand/sites-test.ts
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeVM from "node:vm";

import { commandLeft } from "./command.ts";
import { forkServerSettings } from "./server.ts";
import { forkLinkPreview, withLinkPreview } from "./link-preview.ts";
import { addresses, followHeadings, renamePage, undecidedLines } from "./pages.ts";
import { ownNames } from "./relay.ts";
import { renameSettings } from "./settings.ts";
import { hashWrapper, phoneNamesPlugin, WRAPPER_FILE } from "./phone.ts";
import {
  SITES,
  applySites,
  cutNames,
  downloadNamesLeft,
  programNamesLeft,
  type Site,
} from "./sites.ts";
import { isToolSource, TOOL_TABLE, toolNames, toolsWithoutName } from "./tools.ts";
import {
  forkBrandPlugin,
  placedWords,
  putBack,
  readForkBrandNames,
  readForkSettings,
  readSearchWords,
  renameText,
} from "./vite-plugin.ts";

const context = {
  error: (message: string): never => {
    throw new Error(message);
  },
};
const table = (sites: ReadonlyArray<Site>) => new Map([["a.ts", sites]]);

NodeTest.test("a site is changed as often as it says, and nothing else is", () => {
  const sites = table([{ from: '"t3-x"', to: '"ours-x"', count: 2 }]);
  const result = applySites("a.ts", 'f("t3-x", "t3-x", "t3-xy")', sites);
  NodeAssert.deepEqual(result, {
    text: 'f("ours-x", "ours-x", "t3-xy")',
    problems: [],
    added: [],
  });
  NodeAssert.equal(applySites("b.ts", '"t3-x"', sites).text, '"t3-x"');
});

NodeTest.test("a text that is gone, or stands there too often, is a problem", () => {
  const sites = table([{ from: '"t3-x"', to: '"ours-x"' }]);
  NodeAssert.match(applySites("a.ts", "f()", sites).problems.join(), /expected 1 .* found 0/);
  NodeAssert.match(applySites("a.ts", '"t3-x""t3-x"', sites).problems.join(), /found 2/);
  // Both stop a build. Only the first stops a sync: the second is a place upstream added.
  NodeAssert.deepEqual(applySites("a.ts", "f()", sites).added, []);
  NodeAssert.match(applySites("a.ts", '"t3-x""t3-x"', sites).added.join(), /found 2/);
});

NodeTest.test("of two texts, one inside the other, the longer one wins", () => {
  const sites = table([
    { from: "t3-x", to: "short" },
    { from: "t3-x-long", to: "long" },
  ]);
  NodeAssert.deepEqual(applySites("a.ts", "t3-x t3-x-long", sites), {
    text: "short long",
    problems: [],
    added: [],
  });
});

NodeTest.test("what the table writes holds no upstream form", () => {
  const upstream = /t3[ _-]?(?:code|tools|chat|snapshot)|t3\.codes|(?<![A-Za-z0-9])t3[-_"/]/i;
  // The packaged copy of a program is renamed from upstream's name, and agents' shared session
  // lists hold folders of upstream's app beside ours.
  const meant = [
    /\.replace\("t3-", "shipdiff-"\)/g,
    '|| normalized.includes("/.t3/worktrees/")',
    "T3_(?:ACP|MCP|PI|SSH_AUTH)",
    "(?:SHIPDIFF|T3CODE|)_",
    "(?:SHIPDIFF|T3CODE)_THREAD_ID$",
    // The settings rule makes this one ours.
    "T3_ACP_MCP",
    /T3_PI_MCP_EXTENSION_PATH_ENV/g,
    // Both apps may work in one repository: branches either made, and private refs to leave alone.
    "(?:shipdiff|t3code)[/-]pr-",
    /\|t3(?:\|t3code)?\)(?=[/[-])/g,
    "/^(?:shipdiff|t3)-create-",
    /"(?:--exclude=)?refs\/t3\/(?:\*|orchestration-v2\/checkpoints\/(?:\*\*)?)"/g,
    'const official = "refs/t3/orchestration-v2/checkpoints";',
    // The account window's page, which its callers name as upstream does.
    '.replace(/^t3-/, "shipdiff-")',
    // Links and sign-ins of a computer on upstream's build.
    "(?:shipdiff|t3code)(?:-[a-z]+)?:$/",
    ', "t3code:", "t3code-dev:"]',
    // Tool calls in threads that came from the official app, and calls to and from its computers.
    "(?:t3[-_ ]?code|ship[-_ ]?different)",
    "(?:t3[-_]code|ship[-_]different)[-_]direct|t3-code|t3_code|t3code|",
    "(?:t3_?code|ship_?different)",
    "(?:t3-code|ship-different)-",
    "t3_(?!code(?:_|$))",
    '"t3_code_direct",',
    '"t3-code-direct", "ship-different",',
    '? "t3-code" : "t3-code-direct"',
    /"t3_"/g,
    // A refusal from such a computer, and the calls that end a turn in such a thread.
    '"$1$2t3_"',
    /\(\?:t3\|shipdiff\)_/g,
    /\$T3_(?:RUNTIME_DIR|STAGING)/g,
    // Constants of upstream's, named beside the value a line changes.
    /\b(?:[A-Z0-9]+_)*T3_(?:DIRECT_)?MCP_SERVER\b/g,
    // A project's scripts get upstream's names for these beside ours.
    /T3(?:CODE)?_(?:PROJECT|WORKTREE)_[A-Z_]+/g,
  ];
  for (const [file, sites] of SITES) {
    for (const { to } of sites) {
      const text = meant.reduce<string>(
        (left, code) => left.replace(code, ""),
        to.replace(/\s+/g, " "),
      );
      NodeAssert.doesNotMatch(text, upstream, file);
    }
  }
});

NodeTest.test("names of ours that a site writes are left alone when names are put back", () => {
  const names = readForkBrandNames();
  const placed = placedWords(names, SITES);
  const word = "dev.shipdifferent.ShipDiff.desktop";
  NodeAssert.ok(placed.includes(word));
  const text = `entry("${word}"); title("Ship Different")`;
  NodeAssert.equal(putBack(text, names, placed), `entry("${word}"); title("T3 Code")`);
  NodeAssert.notEqual(putBack(text, names), putBack(text, names, placed));
});

NodeTest.test("every text the table writes comes back as it was, so the build can go on", () => {
  const names = [...readForkBrandNames(), ...readForkSettings()];
  const placed = placedWords(names, SITES);
  for (const [file, sites] of SITES) {
    for (const { to } of sites) {
      NodeAssert.equal(putBack(renameText(to, names, []).text, names, placed), to, file);
    }
  }
});

// Each setting as code, a script and a text spell it, and what must not be taken for one.
const SPELLINGS: ReadonlyArray<readonly [string, string]> = [
  ["env.T3CODE_HOME", "env.SHIPDIFF_HOME"],
  ['"$T3CODE_HOME/bin"', '"$SHIPDIFF_HOME/bin"'],
  ["${T3CODE_HOME:-x}", "${SHIPDIFF_HOME:-x}"],
  ['key.startsWith("T3CODE_")', 'key.startsWith("SHIPDIFF_")'],
  ["`T3CODE_${name}_TIMEOUT`", "`SHIPDIFF_${name}_TIMEOUT`"],
  ['"a\\nT3CODE_HOME=b"', '"a\\nSHIPDIFF_HOME=b"'],
  ["T3_ACP_MCP_NODE", "SHIPDIFF_ACP_MCP_NODE"],
  ["T3_BOOT_SERVICE_UNIT", "SHIPDIFF_BOOT_SERVICE_UNIT"],
  ["T3_CAPTAIN", "SHIPDIFF_CAPTAIN"],
  ["T3CODE_PROJECT_ROOTS", "SHIPDIFF_PROJECT_ROOTS"],
];
const NO_SETTING = [
  "__T3CODE_ENV_PATH_START__",
  "VITE_T3CODE_RELAY_URL",
  "T3CODE_PROJECT_ROOT",
  "T3CODE_WORKTREE_PATH",
  "T3_WORKTREE_BRANCH",
  "T3_MCP_URL_ENV",
  "T3_CAPTAIN_ENV",
  "T3_HOME_LINE",
];

NodeTest.test("a setting is renamed in every spelling, and put back", () => {
  const names = readForkSettings();
  for (const [upstream, ours] of SPELLINGS) {
    NodeAssert.equal(renameText(upstream, names, []).text, ours);
    NodeAssert.equal(renameSettings(upstream, "SHIPDIFF_"), ours);
    NodeAssert.equal(putBack(ours, names), upstream);
  }
  for (const text of NO_SETTING) NodeAssert.equal(renameText(text, names, []).text, text);
});

NodeTest.test("a terminal is given no setting of the program's own, of either app", () => {
  const [site] = SITES.get("apps/server/src/terminal/Manager.ts") ?? [];
  const code = renameText(site?.to ?? "", readForkSettings(), []).text;
  const pattern = /\/(.+)\//.exec(code)?.[1] ?? "";
  for (const name of [
    "SHIPDIFF_HOME",
    "SHIPDIFF_MCP_BEARER_TOKEN",
    "T3CODE_WORKTREE_PATH",
    "T3CODE_DEV_AUTH_TOKEN",
    "T3_ACP_MCP_AUTHORIZATION",
    "T3_MCP_BEARER_TOKEN",
    "T3_PI_MCP_EXTENSION_PATH",
    "T3_SSH_AUTH_SECRET",
  ]) {
    NodeAssert.match(name, new RegExp(pattern));
  }
  for (const name of ["PATH", "T3_WORKTREE_ROOT"]) {
    NodeAssert.doesNotMatch(name, new RegExp(pattern));
  }
});

NodeTest.test("a Pi session is given no credential of an earlier session, of either app", () => {
  const [site] = SITES.get("packages/provider-pi/src/server/mcpInjection.ts") ?? [];
  const code = renameText(site?.to ?? "", readForkSettings(), []).text;
  const clear = NodeVM.compileFunction(`${code}\nreturn environment;`, [
    "environment",
    "T3_PI_MCP_EXTENSION_PATH_ENV",
  ]);
  const left: unknown = clear(
    {
      PATH: "/bin",
      T3_ACP_MCP_AUTHORIZATION: "theirs",
      T3_SSH_AUTH_SECRET: "theirs",
      T3_MCP_URL: "theirs",
      T3_MCP_BEARER_TOKEN: "theirs",
      T3_PI_MCP_EXTENSION_PATH: "theirs",
      SHIPDIFF_PI_MCP_EXTENSION_PATH: "ours",
    },
    "SHIPDIFF_PI_MCP_EXTENSION_PATH",
  );
  NodeAssert.deepEqual(left, { PATH: "/bin" });
});

NodeTest.test("an agent's own terminal is given no credential of an earlier session", () => {
  const [site] = SITES.get("packages/provider-acp/src/server/clientTerminals.ts") ?? [];
  const code = renameText(site?.to ?? "", readForkSettings(), []).text;
  const pattern = new RegExp(/\/(.+)\/i/.exec(code)?.[1] ?? "", "i");
  for (const name of [
    "SHIPDIFF_ACP_MCP_AUTHORIZATION",
    "SHIPDIFF_THREAD_ID",
    "T3_ACP_MCP_AUTHORIZATION",
    "T3_MCP_BEARER_TOKEN",
    "T3_PI_MCP_EXTENSION_PATH",
    "T3_SSH_AUTH_SECRET",
    "T3CODE_THREAD_ID",
  ]) {
    NodeAssert.match(name, pattern);
  }
  for (const name of ["PATH", "SHIPDIFF_HOME", "T3CODE_THREAD_IDS"]) {
    NodeAssert.doesNotMatch(name, pattern);
  }
});

NodeTest.test("a branch either app made is known as one", () => {
  const written = (file: string, start: string) => {
    const to = (SITES.get(file) ?? []).map((site) => site.to).find((text) => text.includes(start));
    return (to ?? "").replaceAll("${WORKTREE_BRANCH_PREFIX}", "shipdiff");
  };
  const temporary = new RegExp(
    `${written("packages/shared/src/git.ts", "`^(?:").slice(1)}[0-9a-f]{8})$`,
  );
  const pullRequest = new RegExp(
    /\/(.+)\/u/.exec(written("apps/server/src/git/GitManager.ts", "]pr-"))?.[1] ?? "",
    "u",
  );
  for (const app of ["shipdiff", "t3"]) {
    NodeAssert.match(`${app}/0123abcd`, temporary);
    NodeAssert.match(`${app}-0123abcd`, temporary);
  }
  NodeAssert.doesNotMatch("feature/0123abcd", temporary);
  for (const branch of ["shipdiff/pr-7/fix", "shipdiff-pr-7-fix", "t3code/pr-7/fix"]) {
    NodeAssert.match(branch, pullRequest);
  }
});

NodeTest.test("the base of a branch, noted by one app, is found by the other", () => {
  const notes = {
    "git/GitManager.ts": ["t3-merge-base-ref`"],
    "vcs/GitVcsDriverCore.ts": ["t3-merge-base`", "t3-merge-base-ref`"],
  };
  const root = NodePath.join(import.meta.dirname, "../../apps/server/src");
  for (const [file, names] of Object.entries(notes)) {
    const source = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    const built = applySites(`apps/server/src/${file}`, source).text;
    for (const name of names) {
      const times = source.split(name).length;
      NodeAssert.ok(times > 1, `${file}: upstream no longer writes ${name}`);
      NodeAssert.equal(built.split(name).length, times, `${file}: ${name}`);
    }
  }
});

NodeTest.test("a link is written with our scheme, and read with either app's", () => {
  for (const file of ["remote", "promptLinks"]) {
    const sites = SITES.get(`packages/shared/src/${file}.ts`) ?? [];
    const read = new RegExp(sites.find((site) => site.to.startsWith("/"))?.to.slice(1, -1) ?? "");
    for (const scheme of ["shipdiff:", "shipdiff-dev:", "t3code:"]) NodeAssert.match(scheme, read);
    NodeAssert.doesNotMatch("https:", read);
    NodeAssert.ok(sites.some((site) => /^(?:`shipdiff:\/\/|scheme = "shipdiff")/.test(site.to)));
  }
});

NodeTest.test("the official app's private checkpoints stay out of our branch list", () => {
  const sites = SITES.get("apps/server/src/vcs/GitVcsDriverCore.ts") ?? [];
  const [test = "", each = ""] = ["!stdout.includes", "spaceIndex !== -1"].map(
    (text) => sites.find((site) => site.to.includes(text))?.to ?? "",
  );
  const kept = NodeVM.compileFunction(
    `${test} return stdout; }
    const kept = [];
    for (const line of stdout.split("\\n")) {
      const spaceIndex = line.indexOf(" ");
      ${each} continue; }
      kept.push(line);
    }
    return kept.join("\\n");`,
    ["stdout", "CHECKPOINT_REFS_PREFIX_SLASH"],
  );
  const refs = ["a refs/heads/t3/x", "b refs/t3/orchestration-v2/checkpoints/1"];
  const ours = "refs/shipdiff/orchestration-v2/checkpoints/";
  NodeAssert.equal(kept(refs.join("\n"), ours), refs[0]);
  NodeAssert.equal(kept(`${refs[0]}\nc ${ours}2`, ours), refs[0]);
  NodeAssert.ok(sites.some((site) => site.to.includes('"--exclude=refs/t3/orchestration-v2/')));
});

NodeTest.test(
  "on Windows both apps' checkpoints stay out of the branch list, and nothing else",
  () => {
    const sites = SITES.get("apps/server/src/vcs/GitVcsDriverCore.ts") ?? [];
    const [parents = "", loose = "", packed = ""] = [
      "const parents",
      "parents.includes(ref)",
      "startsWith(own))) continue;",
    ].map((text) => sites.find((site) => site.to.includes(text))?.to ?? "");
    // As upstream walks them: each folder's entries for loose refs, whole names for packed ones.
    const listed = NodeVM.compileFunction(
      `${parents}
    const asked = [];
    for (const ref of loose) { ${loose} asked.push(ref); }
    for (const ref of packed) { ${packed} asked.push(parents.findLast((dir) => ref.startsWith(dir + "/")) + " of " + ref); }
    return asked;`,
      ["loose", "packed", "CHECKPOINT_REFS_PREFIX", "CHECKPOINT_REFS_PREFIX_SLASH"],
    );
    const own = "refs/shipdiff/orchestration-v2/checkpoints";
    const both = [own, "refs/t3/orchestration-v2/checkpoints"];
    const folders = both.flatMap((ref) => [
      ref.split("/", 2).join("/"),
      ref.split("/", 3).join("/"),
    ]);
    const kept = ["refs/shipdiff/fetch-ref", "refs/t3/orchestration-v2/other", "refs/mine"];
    const others = both.map((ref) => ref.replace("checkpoints", "other/3"));
    const packedRefs = [...both.map((ref) => `${ref}/a/1`), "refs/t3/review-guide/2", ...others];
    NodeAssert.deepEqual(
      [...listed([...both, ...folders, ...kept], packedRefs, own, `${own}/`)],
      [
        ...kept,
        "refs/t3 of refs/t3/review-guide/2",
        ...others.map((ref) => `${ref.split("/", 3).join("/")} of ${ref}`),
      ],
    );
  },
);

NodeTest.test("the AppArmor profile holds for our browser's folder and for no other app's", () => {
  const texts = ["preview/PreviewBrowserHost", "preview/PreviewBrowser", "cli/browser"].map(
    (file) => (SITES.get(`apps/server/src/${file}.ts`) ?? []).map((site) => site.to).join("\n"),
  );
  const [, folder = ""] = /profile \S+ \/\*\*\/tools\/([^/]+)\//.exec(texts[0] ?? "") ?? [];
  NodeAssert.match(folder, /^shipdiff-/);
  for (const text of texts.slice(1)) NodeAssert.ok(text.includes(`"${folder}"`), text);
});

NodeTest.test("a project's scripts get both names for each value", () => {
  const names = readForkSettings();
  const values: Readonly<Record<string, ReadonlyArray<string>>> = {
    "packages/shared/src/projectScripts.ts": ["T3CODE_PROJECT_ROOT", "T3CODE_WORKTREE_PATH"],
    "apps/server/src/workspace/TaskFolders.ts": [
      "T3_PROJECT_ROOT",
      "T3_WORKTREE_ROOT",
      "T3_WORKTREE_PROJECT_PATH",
      "T3_WORKTREE_BRANCH",
      "T3_WORKTREE_BASE",
      "T3_WORKTREE_REPOSITORIES",
    ],
  };
  for (const [file, upstream] of Object.entries(values)) {
    const pairs = (SITES.get(file) ?? []).map(({ to }) => to.split("\n"));
    const named = pairs.map((lines) => lines.map((line) => /[A-Z][A-Z0-9_]{5,}/.exec(line)?.[0]));
    NodeAssert.deepEqual(
      named,
      upstream.map((name) => [name.replace(/^T3(?:CODE)?_/, "SHIPDIFF_"), name]),
    );
    for (const lines of pairs) {
      const [ours, theirs] = lines.map((line) => line.replace(/[A-Z][A-Z0-9_]{5,}/, ""));
      NodeAssert.equal(ours, theirs);
      NodeAssert.equal(renameText(lines.join("\n"), names, []).text, lines.join("\n"));
      NodeAssert.equal(putBack(lines.join("\n"), names), lines.join("\n"));
    }
  }
});

const root = NodePath.join(import.meta.dirname, "../..");
const toolTable = NodeFS.readFileSync(NodePath.join(root, TOOL_TABLE), "utf8");
const tools = [...toolTable.matchAll(/^ {2}([a-z0-9_]+): tool\(/gm)].map(([, name = ""]) => name);

NodeTest.test("every tool of upstream's table is renamed, however it is written", () => {
  const names = readForkSettings();
  const rename = (text: string) => renameText(text, names, []).text;
  const named = tools.filter((name) => name.startsWith("t3_"));
  NodeAssert.ok(named.length > 50, String(named.length));
  for (const name of named) {
    const ours = name.replace("t3_", "shipdiff_");
    for (const text of [`"${name}"`, `{ ${name}: 1 }`, `"mcp__t3-code__${name}"`]) {
      NodeAssert.equal(rename(text), text.replace(name, ours));
      NodeAssert.equal(putBack(rename(text), names), text);
    }
  }
  NodeAssert.equal(
    rename("`t3_queue_${action}`, t3_thread_*"),
    "`shipdiff_queue_${action}`, shipdiff_thread_*",
  );
  // Counters, the shell's functions, tags and codes that are no tools.
  const others =
    "t3_runs_total t3_pid_alive t3_relay t3_code_tools t3_workspace_missing t3_feedback_form not_t3_thread_x";
  NodeAssert.equal(rename(others), others);
  NodeAssert.throws(() => toolNames("", "shipdiff_"), /no tool's definition/);
});

NodeTest.test("a tool the server registers and the table no longer defines is reported", () => {
  const sources = NodeFS.globSync("apps/server/src/mcp/**/*.ts", { cwd: root })
    .filter(isToolSource)
    .map((file) => NodeFS.readFileSync(NodePath.join(root, file), "utf8"))
    .join("\n");
  const missing = (table: string) => toolsWithoutName(sources, toolNames(table, "shipdiff_"));
  NodeAssert.deepEqual(missing(toolTable), []);
  const moved = toolTable.replace(
    "  t3_feedback: tool(",
    "  t3_feedback: FEEDBACK,\n  other: tool(",
  );
  NodeAssert.notEqual(moved, toolTable);
  NodeAssert.deepEqual(missing(moved), ["t3_feedback"]);
});

NodeTest.test(
  "a person's own server under our server's name is skipped, not the whole file",
  () => {
    const file = "apps/server/src/serverSettings.ts";
    const { text } = applySites(file, NodeFS.readFileSync(NodePath.join(root, file), "utf8"));
    const code = /^function readMcpServerSnippets[\s\S]*?^}$/m.exec(text)?.[0] ?? "";
    const read = NodeVM.compileFunction(
      `${NodeModule.stripTypeScriptTypes(code)}
    return readMcpServerSnippets(file);`,
      ["file", "Predicate", "readMcpServerSnippet", "withoutUndefined"],
    );
    const mcpServers = {
      "ship-different": 1,
      "ship-different-direct": 2,
      "ship-different-2": 3,
      x: 4,
    };
    const settings = read(
      { mcpServers, telemetryTier: "off", projectSettingsOverrides: { p: { mcpServers } } },
      { isObject: (value: unknown) => typeof value === "object" && value !== null },
      (entry: unknown) => entry,
      (value: unknown) => value,
    );
    const kept = { "ship-different-2": 3, x: 4 };
    NodeAssert.equal(
      JSON.stringify(settings),
      JSON.stringify({
        mcpServers: kept,
        telemetryTier: "off",
        projectSettingsOverrides: { p: { mcpServers: kept } },
      }),
    );
  },
);

NodeTest.test("no agent's name for a tool of ours is longer than a model takes", () => {
  const { text } = applySites(TOOL_TABLE, toolTable);
  NodeAssert.ok(text.includes('"ship-different"'));
  const [site] = (SITES.get("packages/provider-opencode/src/server/v2/adapter.ts") ?? []).filter(
    ({ to }) => to.includes("digest"),
  );
  const [, digits = ""] = /slice\(0, (\d+)\)/.exec(site?.to ?? "") ?? [];
  for (const name of tools.map((tool) => tool.replace(/^t3_/, "shipdiff_"))) {
    for (const server of [
      "mcp__ship-different__",
      `ship-different-${"0".repeat(Number(digits))}_`,
    ]) {
      NodeAssert.ok(`${server}${name}`.length <= 64, `${server}${name}`);
    }
  }
});

// Upstream's resolver with our lines in it, as the build has it.
const resolver = () => {
  const { text, problems } = applySites(TOOL_TABLE, toolTable);
  NodeAssert.deepEqual(problems, []);
  const code = NodeModule.stripTypeScriptTypes(renameText(text, readForkSettings(), []).text);
  return NodeVM.compileFunction(
    `${code.replace(/^export /gm, "")}\nreturn resolveT3McpToolId;`,
  )() as (name: string) => string | null;
};

NodeTest.test("a tool call is known by our names, and in an older thread by upstream's", () => {
  const resolve = resolver();
  const read = "shipdiff_thread_read";
  for (const written of [
    read,
    `mcp__ship-different__${read}`,
    `mcp__ship_different__${read}`,
    `ship-different.${read}`,
    `ship-different-direct.${read}`,
    `ship-different-01234567_${read}`,
    "t3_thread_read",
    "mcp__t3-code__t3_thread_read",
    "mcp__t3_code__t3_thread_read",
    "t3-code.t3_thread_read",
    "t3_code_t3_thread_read",
    "t3-code-0123456789abcdef_t3_thread_read",
  ]) {
    NodeAssert.equal(resolve(written), read, written);
  }
  for (const written of ["mcp__ship-different__delegate_task", "t3_code_delegate_task"]) {
    NodeAssert.equal(resolve(written), "delegate_task", written);
  }
  NodeAssert.equal(resolve("mcp__other__t3_thread_read"), null);
  NodeAssert.equal(resolve("t3_runs_total"), null);
});

NodeTest.test("a linked computer is called by the official names, and may call us by them", () => {
  const names = readForkSettings();
  const lines = (file: string) =>
    (SITES.get(`apps/server/src/${file}.ts`) ?? []).map(
      (site) => renameText(site.to, names, []).text,
    );
  const params = lines("peer/PeerMcpClient").find((line) => line.startsWith("params")) ?? "";
  const sent = NodeVM.compileFunction(`return ({ ${params}: 1 } }).params.name;`, ["input"]);
  NodeAssert.equal(sent({ tool: "shipdiff_thread_read" }), "t3_thread_read");
  NodeAssert.equal(sent({ tool: "delegate_task" }), "delegate_task");

  const code =
    lines("mcp/McpHttpServer").find((line) => line.includes("answeringBothNames =")) ?? "";
  const added: Array<string> = [];
  NodeVM.compileFunction(
    `${NodeModule.stripTypeScriptTypes(code)}
    answeringBothNames(server).addTool({ tool: { name: "shipdiff_thread_read" } });
    answeringBothNames(server).addTool({ tool: { name: "delegate_task" } });`,
    ["McpServer", "McpSchema", "Effect", "server"],
  )(
    { McpServer: { of: (value: object) => value } },
    {
      Tool: function (this: object, tool: object) {
        Object.assign(this, tool);
      },
    },
    { andThen: () => undefined },
    { addTool: (options: { tool: { name: string } }) => added.push(options.tool.name) },
  );
  NodeAssert.deepEqual(added, ["shipdiff_thread_read", "t3_thread_read", "delegate_task"]);
});

/** A file of upstream's as a build has it: its lines of the table, then the names by rule. */
const built = (file: string) =>
  renameText(
    applySites(file, NodeFS.readFileSync(NodePath.join(root, file), "utf8")).text,
    [...readForkBrandNames(), ...readForkSettings()],
    [],
  ).text;
const found = (text: string, pattern: RegExp) => {
  const [match] = pattern.exec(text) ?? [];
  if (match === undefined) throw new Error(`no ${pattern} in the built file`);
  return match;
};
const piece = (text: string, pattern: RegExp) =>
  NodeModule.stripTypeScriptTypes(found(text, pattern).replaceAll("export const", "const"));

// How a computer refuses a tool's argument it does not know, and an upload it no longer has.
const refusals = (prefix: string) => ({
  argument: (tool: string, name: string) =>
    `Invalid parameters for tool '${prefix}${tool}': Unknown arguments "x", "${name}". Accepted arguments: threadId.`,
  upload: `The file must be a pending upload from ${prefix}attachment_prepare_upload.`,
});

// Texts that quote what a person named: a thread's id, a branch.
const quoting = (prefix: string) => [
  `Thread ${prefix}customer is no longer available.`,
  `${prefix}attachment_prepare_upload is checked out in another worktree here and differs.`,
];

NodeTest.test("a linked computer's refusal is understood in either app's spelling", () => {
  const forwarding = built("apps/server/src/peer/PeerForwarding.ts");
  const handoff = built("apps/server/src/peer/handoff/ThreadHandoff.ts");
  const read = NodeVM.compileFunction(
    `${piece(forwarding, /^const BEFORE_POSITION_REFUSAL =[\s\S]*?;$/m)}
    ${piece(forwarding, /(?<=^(?:export )?)const refusesBeforePosition =[\s\S]*?\.test\(failure\.message\);$/m)}
    ${piece(handoff, /^const refusesArgument =[\s\S]*?=== true;$/m)}
    ${piece(handoff, /^const NOT_PENDING =[\s\S]*?;$/m)}
    const failure = { code: "invalid_request", message };
    return {
      position: refusesBeforePosition(failure),
      group: refusesArgument(failure, "group"),
      upload: NOT_PENDING.test(message),
    };`,
    ["message"],
  ) as (message: string) => Record<string, unknown>;
  for (const prefix of ["t3_", "shipdiff_"]) {
    const { argument, upload } = refusals(prefix);
    NodeAssert.equal(read(argument("thread_read", "beforePosition")).position, true, prefix);
    NodeAssert.equal(read(argument("thread_read", "other")).position, false, prefix);
    NodeAssert.equal(read(argument("thread_import", "group")).group, true, prefix);
    NodeAssert.equal(read(argument("thread_import", "scratch")).group, false, prefix);
    NodeAssert.equal(read(upload).upload, true, prefix);
    NodeAssert.equal(read(`${upload} Again.`).upload, false, prefix);
  }
  // Every place that compares the sentence, and none that compares it as one spelling's text.
  NodeAssert.equal(handoff.match(/NOT_PENDING\.test\(/g)?.length, 3);
  NodeAssert.doesNotMatch(handoff, /"The file must be a pending upload|[!=]== NOT_PENDING/);
  // The sentence itself, where it is written.
  const sentence = refusals("shipdiff_").upload;
  NodeAssert.ok(built("apps/server/src/peer/handoff/HandoffImport.ts").includes(sentence));
});

NodeTest.test("a linked computer's words reach the reader as it wrote them", () => {
  const code = built("apps/server/src/peer/PeerMcpClient.ts");
  const answer = NodeVM.compileFunction(
    `const failed = (body) => {
      ${found(code, /^ {6}if \(body\.error !== undefined\) \{[\s\S]*?^ {6}\}$/m)}
      ${found(code, /^ {6}const text = body\.result[\s\S]*?^ {6}if [\s\S]*?^ {6}\}$/m)}
    };
    return failed(body).message;`,
    ["Result", "OrchestratorMcpFailure", "ToolFailures", "decodeFailure", "body"],
  );
  // The two ways to name the stage a call failed at, which is for the statistics alone.
  const stages = {
    atStage: (failure: object) => failure,
    orchestrationFailure: (_stage: string, message: string) => ({ message }),
  };
  const decode = (text: string) =>
    text.startsWith("{") ? { _tag: "Some", value: JSON.parse(text) } : { _tag: "None" };
  const told = (body: object) =>
    answer({ fail: (failure: object) => failure }, Object, stages, decode, body);
  const refused = (text: string) => ({ result: { isError: true, content: [{ text }] } });
  for (const message of ["t3_", "shipdiff_"].flatMap((prefix) => [
    ...quoting(prefix),
    refusals(prefix).upload,
  ])) {
    NodeAssert.equal(told({ error: { message } }), message);
    NodeAssert.equal(told(refused(message)), message);
    NodeAssert.equal(told(refused(JSON.stringify({ code: "x", message }))), message);
  }
});

NodeTest.test("a call is refused in the spelling it came in", () => {
  const code = built("apps/server/src/mcp/McpHttpServer.ts");
  interface Added {
    readonly tool: { readonly name: string };
    readonly handle: (payload: { readonly error?: string; readonly text?: string }) => {
      readonly value?: { readonly content: ReadonlyArray<{ readonly text: string }> };
      readonly error?: { readonly message: string };
    };
  }
  const added = new Map<string, Added["handle"]>();
  // Just enough of an effect: a value or an error, and what is done to each.
  const outcome = (state: object): object => ({
    ...state,
    pipe: (...steps: ReadonlyArray<(state: object) => object>) =>
      outcome(steps.reduce((left, step) => step(left), state)),
  });
  const over = (key: string) => (change: (value: unknown) => unknown) => (state: object) =>
    key in state ? { [key]: change(Reflect.get(state, key)) } : state;
  const holder = function (this: object, fields: object) {
    Object.assign(this, fields);
  };
  NodeVM.compileFunction(
    `${piece(code, /^const inOfficialNames =[\s\S]*?^ {2}\);$/m)}
    ${piece(code, /^const answeringBothNames = [\s\S]*?^ {2}\}\);$/m)}
    answeringBothNames(server).addTool(options);`,
    ["McpServer", "McpSchema", "Effect", "isMcpInvalidParams", "server", "options"],
  )(
    { McpServer: { of: (value: object) => value } },
    { Tool: holder, CallToolResult: holder, InvalidParams: holder },
    { andThen: () => undefined, map: over("value"), mapError: over("error") },
    () => true,
    { addTool: ({ tool, handle }: Added) => added.set(tool.name, handle) },
    {
      tool: { name: "shipdiff_thread_import" },
      handle: ({ error, text }: { readonly error?: string; readonly text?: string }) =>
        outcome(
          error === undefined
            ? { value: { isError: true, content: [{ type: "text", text }] } }
            : { error: { message: error } },
        ),
    },
  );
  for (const prefix of ["t3_", "shipdiff_"]) {
    const handle = added.get(`${prefix}thread_import`);
    NodeAssert.ok(handle, prefix);
    const json = (message: string) => JSON.stringify({ code: "invalid_request", message });
    const text = (sent: string) => handle({ text: sent }).value?.content[0]?.text;
    const error = (sent: string) => handle({ error: sent }).error?.message;
    const ours = refusals("shipdiff_");
    const told = refusals(prefix);
    NodeAssert.equal(text(json(ours.upload)), json(told.upload));
    // The argument's name is the caller's own word, also when it looks like a tool of ours.
    for (const name of ["group", "shipdiff_customer", "t3_customer"]) {
      NodeAssert.equal(
        error(ours.argument("thread_import", name)),
        told.argument("thread_import", name),
      );
    }
    for (const said of ["t3_", "shipdiff_"].flatMap(quoting)) {
      NodeAssert.equal(text(said), said);
      NodeAssert.equal(text(json(said)), json(said));
      NodeAssert.equal(error(said), said);
    }
  }
});

NodeTest.test("a linked computer is known by the label either app gives it", () => {
  const text = built("packages/client-runtime/src/accessMatrix.ts");
  const name = NodeVM.compileFunction(
    `${piece(text, /^const MCP_CLIENT_SUBJECT = .*;$/m)}
    ${piece(text, /^const LINKED_MACHINE_PREFIX = .*;$/m)}
    ${piece(text, /^function linkedMachineName\([\s\S]*?^\}$/m)}
    return linkedMachineName({ subject: "mcp-client", client: { label } });`,
    ["label"],
  ) as (label: string | null) => unknown;
  NodeAssert.equal(name("T3 Code · cups"), "cups");
  NodeAssert.equal(name("Ship Different · cups"), "cups");
  NodeAssert.equal(name("ChatGPT"), null);
  NodeAssert.equal(name(null), null);
});

NodeTest.test("a call that ends a turn is known in a thread of either app", () => {
  const text = built("packages/shared/src/turnFoldReplies.ts");
  const pattern = NodeVM.compileFunction(
    `${piece(text, /^const HOUSEKEEPING_TOOL_RE =[\s\S]*?;$/m)}
    return (name) => HOUSEKEEPING_TOOL_RE.test(name);`,
  )() as (name: string) => boolean;
  for (const tool of ["background_wait", "preview_close", "thread_organize"]) {
    NodeAssert.ok(pattern(`t3-code.t3_${tool}`), tool);
    NodeAssert.ok(pattern(`mcp__ship-different__shipdiff_${tool}`.replace("__s", ".s")), tool);
    NodeAssert.ok(!pattern(`t3-code.${tool}s`), tool);
  }
});

// The command as code and sentences hold it, and what else is spelled t3.
const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ["return `t3 ${subcommand}`;", "return `shipdiff ${subcommand}`;"],
  ['"Run `t3` to get started."', '"Run `shipdiff` to get started."'],
  ["`Or run \\`t3 up\\`.`", "`Or run \\`shipdiff up\\`.`"],
  ['"Could not install t3"', '"Could not install shipdiff"'],
  ['"while downloading t3. Check"', '"while downloading shipdiff. Check"'],
  ['"Remove t3 from this machine?"', '"Remove shipdiff from this machine?"'],
  ["msg`The t3@${version} update failed.`", "msg`The shipdiff@${version} update failed.`"],
  ["install t3 %s on it", "install shipdiff %s on it"],
  ["$(command -v t3 2>/dev/null)", "$(command -v shipdiff 2>/dev/null)"],
  ['jsx("code", { children: "t3" })', 'jsx("code", { children: "shipdiff" })'],
  ['"Der t3-Befehl"', '"Der shipdiff-Befehl"'],
  ['"t3 を実行"', '"shipdiff を実行"'],
  ['"或在`t3`中"', '"或在`shipdiff`中"'],
  ["t3 or t3/ produces t3/add-search", "shipdiff or shipdiff/ produces shipdiff/add-search"],
  ["`hermes mcp add t3code --url`", "`hermes mcp add ship-different --url`"],
  ["Add t3code under mcp_servers", "Add ship-different under mcp_servers"],
];
const NO_COMMAND = [
  "const t3 = read(); if (t3 !== undefined) return t3; let t3 in all, t3 of all;",
  "Effect.map(({ t3, spec }) => t3.url); use(t3, 1); t3 ? a : b; { ...t3, workflow }",
  'import t3 from "x"; owner: "t3"; owner === "t3"; `t3.${tool}`; "t3-code"',
  '"/.well-known/t3/environment"; "t3.json"; "https://t3.chat"; ".t3/worktrees"',
  '`npm install -g t3 --force`; `npx t3 serve`; `t3code:theme`; "t3code"',
  "`~/bin/t3 serve`; `./t3 up`",
];

NodeTest.test("the command is renamed in a sentence, and put back; a variable is not one", () => {
  const names = readForkSettings();
  for (const [upstream, ours] of COMMANDS) {
    NodeAssert.equal(renameText(upstream, names, []).text, ours);
    NodeAssert.equal(putBack(ours, names), upstream);
  }
  for (const text of NO_COMMAND) NodeAssert.equal(renameText(text, names, []).text, text);
});

NodeTest.test("the settings search finds our names in every language; they are put back", () => {
  const names = [...readForkBrandNames(), ...readForkSettings(), readSearchWords()];
  const rename = (text: string) => renameText(text, names, ["t3 chat"]).text;
  const catalogues = "apps/web/src/i18n/translations";
  for (const file of [
    "apps/web/src/components/settings/settingsSearch.ts",
    ...NodeFS.readdirSync(NodePath.join(root, catalogues)).map((name) => `${catalogues}/${name}`),
  ]) {
    const upstream = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    NodeAssert.equal(putBack(rename(upstream), names), upstream, file);
    const words = upstream.match(/"[^"`A-Z]*t3 (?:connect|chat)[^"`A-Z]*"/g) ?? [];
    // Japanese and Korean write the names in capitals there, which the names' own rule reads.
    NodeAssert.equal(words.length > 1, !/(?:ja|ko)\.json$/.test(file), file);
    for (const text of words) {
      const typed = text.includes("t3 chat") ? "t3 chat" : "shipdiff ship different connect";
      NodeAssert.ok(rename(text).includes(typed), `${file}: ${rename(text)}`);
      NodeAssert.ok(rename(upstream).includes(rename(text)), `${file}: ${text}`);
    }
  }
  // The command itself, alone or in a sentence, is not such a word.
  for (const text of [
    'command: "t3 connect"',
    '"t3 connect request status"',
    "`Run \\`t3 connect link\\` on it.`",
    '"Run t3 connect again"',
  ]) {
    NodeAssert.equal(rename(text), text.replace("t3", "shipdiff"));
  }
});

NodeTest.test("the rule for the search words touches nothing but them", () => {
  const touched = (text: string) => renameText(text, [readSearchWords()], []).renamed > 0;
  const search = "apps/web/src/components/settings/settingsSearch.ts";
  const words = NodeFS.readFileSync(NodePath.join(root, search), "utf8");
  const catalogues = "apps/web/src/i18n/translations";
  const messages = (name: string) =>
    Object.entries(
      JSON.parse(NodeFS.readFileSync(NodePath.join(root, catalogues, name), "utf8")) as object,
    ).filter(([, message]) => touched(JSON.stringify(message)));
  const known = new Set<string>();
  for (const [key, message] of messages("en.json")) {
    NodeAssert.ok(words.includes(JSON.stringify(message)), `en.json: ${JSON.stringify(message)}`);
    known.add(key);
  }
  NodeAssert.ok(known.size > 0);
  for (const name of NodeFS.readdirSync(NodePath.join(root, catalogues))) {
    for (const [key, message] of messages(name)) {
      NodeAssert.ok(known.has(key), `${name}: ${JSON.stringify(message)}`);
    }
  }
  const packages = NodeFS.readdirSync(NodePath.join(root, "packages")).map(
    (name) => `packages/${name}/src`,
  );
  for (const folder of ["apps/web/src", ...packages]) {
    if (!NodeFS.existsSync(NodePath.join(root, folder))) continue;
    for (const name of NodeFS.readdirSync(NodePath.join(root, folder), { recursive: true })) {
      const file = NodePath.join(folder, String(name));
      if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file) || file === search) continue;
      const text = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
      if (text.includes("t3 connect")) NodeAssert.ok(!touched(text), file);
    }
  }
});

NodeTest.test("a sentence the rename leaves with upstream's command is reported", () => {
  const names = readForkSettings();
  for (const text of [
    '"Run t3, then sign in."',
    '"Is it there? (which -a t3)"',
    '"Enter:t3 up"',
    "`Several are installed: run which -a t3\\`.`",
    '"npx t3 serve"',
    '"Run t3.exe connect --for in PowerShell."',
    "<p>Could not connect. Run t3, then retry.</p>",
    "`Next:\n  t3, then sign in.`",
  ]) {
    NodeAssert.equal(commandLeft(renameText(text, names, []).text).length, 1, text);
  }
  for (const [upstream, ours] of COMMANDS) {
    // Not looked for: an element's whole text, a compound, and the tool server in another app.
    const other = /children|-Befehl|ship-different/.test(ours);
    NodeAssert.equal(commandLeft(upstream).length > 0, !other, upstream);
    NodeAssert.deepEqual(commandLeft(ours), [], ours);
  }
  for (const text of [
    "const t3 = read(); if (t3 !== undefined) return t3; map(({ t3, spec }) => t3.url)",
    '{ t3: Schema.String }; owner: "t3" as const; "urn:t3:params"; `t3.${tool}`; "~/.t3/x"',
    'f(previous, t3); f(a, t3, b); [a, t3]; x = t3; { ...a, t3 }; () => t3; "t3.exe"; see t3.json',
    "f(\n  previous,\n  t3,\n)",
  ]) {
    NodeAssert.deepEqual(commandLeft(text), [], text);
  }
});

/** fork/apply.ts in this checkout with these files as well, in place of its own, or (null) without. */
function applyWith(
  files: Readonly<Record<string, string | null>>,
  ...options: ReadonlyArray<string>
) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-new-places-"));
  try {
    // Every folder is a link, but for those that hold a file given here.
    const made = new Set<string>();
    const make = (folder: string) => {
      if (made.has(folder)) return;
      made.add(folder);
      if (folder !== ".") make(NodePath.dirname(folder));
      const at = NodePath.join(directory, folder);
      if (folder !== ".") NodeFS.rmSync(at, { force: true });
      NodeFS.mkdirSync(at, { recursive: true });
      for (const entry of NodeFS.readdirSync(NodePath.join(root, folder))) {
        if (entry === ".git") continue;
        NodeFS.symlinkSync(NodePath.join(root, folder, entry), NodePath.join(at, entry));
      }
    };
    for (const [file, text] of Object.entries(files)) {
      make(NodePath.dirname(file));
      NodeFS.rmSync(NodePath.join(directory, file), { force: true });
      if (text !== null) NodeFS.writeFileSync(NodePath.join(directory, file), text);
    }
    NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: directory });
    NodeChildProcess.execFileSync("git", ["add", "-f", "-A", "--", "."], { cwd: directory });
    const run = NodeChildProcess.spawnSync(process.execPath, ["fork/apply.ts", ...options], {
      cwd: directory,
      encoding: "utf8",
      // It names every place it would change, and the usual megabyte cuts that off.
      maxBuffer: 64 * 1024 * 1024,
    });
    const places = (mark: string) =>
      run.stderr
        .split("\n")
        .flatMap((line) => (line.startsWith(mark) ? [line.slice(mark.length)] : []));
    // What stops the run, and what it only names.
    return { status: run.status, stops: places("- "), names: places("  * ") };
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

NodeTest.test("a page that still tells a person to type upstream's command is a new place", () => {
  const missed = 'export const help = "Run t3, then sign in.";\n';
  const { names } = applyWith(
    {
      "apps/web/src/missed.ts": missed,
      "apps/web/index.html": "<p>Run t3, then retry.</p>\n",
      "apps/web/epub-preview.html": "<p>Run t3, then retry.</p>\n",
      "apps/web/src/bullet.ts": "const help = `Next:\n* Run t3, then sign in.\n`;\n",
      "apps/web/src/fine.ts": `/**\n * Run t3, then sign in.\n */\n${missed.replace("t3,", "`t3 up`,")}`,
      "apps/web/src/address.ts": 'export const help = "https://docs.example.com/t3";\n',
    },
    "--new-places",
  );
  const named = names.flatMap((place) => /^(\S+): a sentence still/.exec(place)?.[1] ?? []);
  NodeAssert.deepEqual(named.sort(), [
    "apps/web/epub-preview.html",
    "apps/web/index.html",
    "apps/web/src/bullet.ts",
    "apps/web/src/missed.ts",
  ]);
});

NodeTest.test(
  "a place upstream adds stops our builds and no sync; a text that is gone stops both",
  () => {
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    const [listed = "", sites = []] =
      [...SITES].find(([, all]) => typeof (all[0]?.count ?? 1) === "number") ?? [];
    const from = sites[0]?.from ?? NodeAssert.fail("no site with a count");
    const added: Readonly<Record<string, readonly [string, RegExp]>> = {
      [listed]: [`${read(listed)}\n${from}\n`, /expected \d+ of /],
      "apps/web/src/new-sentence.ts": ['export const a = "Run t3, then sign in.";\n', /a sentence/],
      "apps/server/src/new-program.ts": ['export const a = "/opt/t3";\n', /knows our program/],
      "apps/server/src/new-npx.ts": [
        'export const a = "npx t3 serve";\n',
        /runs upstream's program/,
      ],
      "apps/server/src/new-limit.ts": [
        'export const a = "0.1.18-nightly.20261230.7000";\n',
        /names upstream's version/,
      ],
      "apps/server/src/mcp/newTools.ts": [
        `${read("apps/server/src/mcp/toolkits/orchestrator/tools.ts")}\nTool.make("t3_nobody_knows", {});\n`,
        /has no "t3_nobody_knows: tool\("/,
      ],
      "scripts/new-download.ts": ['export const a = "t3-1.2.3-linux-x64.tar.gz";\n', /a download/],
      "apps/server/src/new-page.raw.html": ["<b>T3</b> Code\n", /name in two pieces/],
      "docs/user/new-page.md": ["# T3 Code widgets\n", /a new page/],
      "infra/relay/src/http/newPage.ts": [
        'export const a = "<title>T3 Connect status</title>";\n',
        /the relay would say/,
      ],
      // Our name is put into the contract's texts as they leave; this is another product's.
      "packages/contracts/src/relay.ts": [
        `${read("packages/contracts/src/relay.ts")}\nOpenApi.Summary, "Read the plan of the linked T3 Chat account"\n`,
        /the relay would say/,
      ],
      // A file the contract takes schemas from.
      "packages/contracts/src/relayHostRequests.ts": [
        `${read("packages/contracts/src/relayHostRequests.ts")}\nexport const a = "See https://t3.codes/docs";\n`,
        /the relay would say/,
      ],
      "docs/user/images/new.webp": ["x", /a picture of upstream's/],
      // Every line of it is one the rule leaves alone.
      "docs/user/new-undecided.md": [
        "# Moving to the official T3 Code app\n\nSee the official T3 Code releases.\n",
        /a new page/,
      ],
      "docs/user/terminal.md": [
        `${read("docs/user/terminal.md")}\nGet the official T3 Code app.\n`,
        /our name or upstream's/,
      ],
    };
    const files = Object.fromEntries(Object.entries(added).map(([file, [text]]) => [file, text]));
    const build = applyWith(files, "--new-places");
    const sync = applyWith(files, "--names", "--check");
    NodeAssert.equal(build.status, 1);
    for (const [file, [, message]] of Object.entries(added)) {
      const here = (places: ReadonlyArray<string>) =>
        places.filter((place) => place.startsWith(file) && message.test(place)).length;
      NodeAssert.equal(here(build.names), 1, `a build does not stop at ${file}`);
      NodeAssert.equal(here(sync.names), 1, `a sync does not name ${file}`);
      NodeAssert.equal(here(sync.stops), 0, `a sync stops at ${file}`);
    }
    // A page upstream took away has nothing left to change.
    const page = "docs/user/snap-shot.md";
    const without = applyWith({ [page]: null }, "--names", "--check");
    NodeAssert.ok(
      without.names.some((place) => place.startsWith(`${page}: upstream took the page`)),
    );
    NodeAssert.ok(!without.stops.some((place) => place.startsWith(page)));
    const moved = applyWith({ "packages/contracts/src/relay.ts": null }, "--names", "--check");
    NodeAssert.ok(moved.names.some((place) => /took the relay's contract away/.test(place)));
    const gone = applyWith({ [listed]: read(listed).replaceAll(from, "") }, "--names", "--check");
    NodeAssert.match(gone.stops.join("\n"), /\(fork\/brand\/sites\.ts\), found 0/);
  },
);

NodeTest.test(
  "the relay's public description has our names, and no account of another product",
  () => {
    // Parts of what the relay answered at /openapi.json on 1 January 2027.
    const providerKind = { type: "string", enum: ["manual", "cloudflare_tunnel", "t3_relay"] };
    const link = (description: string) => ({
      post: { operationId: "client.linkEnvironment", requestBody: { description }, providerKind },
    });
    const bearer = (name: string) => ({
      securitySchemes: {
        clientBearer: {
          description: `Clerk session or OAuth bearer token for the signed-in ${name} user.`,
        },
      },
    });
    const upstream = {
      openapi: "3.1.0",
      info: {
        title: "T3 Code Relay API",
        description: "Control-plane API for linking\nT3 environments.",
      },
      paths: {
        "/v1/client/environment-links": link(
          "Links an authenticated cloud user to a T3 environment.",
        ),
        "/v1/client/t3chat-link": { get: { summary: "Get the linked T3 Chat account" } },
        "/v1/client/t3chat-link-requests": { post: { summary: "Start linking a T3 Chat account" } },
      },
      components: bearer("T3 Connect"),
    };
    NodeAssert.deepEqual(ownNames(upstream), {
      openapi: "3.1.0",
      info: {
        title: "Ship Different Relay API",
        description: "Control-plane API for linking\nShipDiff environments.",
      },
      paths: {
        "/v1/client/environment-links": link(
          "Links an authenticated cloud user to a ShipDiff environment.",
        ),
      },
      components: bearer("Ship Different Connect"),
    });
  },
);

NodeTest.test("a guide page that sends people to upstream stops the sync, with its line", () => {
  const read = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
  const links: Readonly<Record<string, string>> = {
    "docs/user/usage.md": "See app.t3.codes.",
    "docs/user/cli.md": "[Download](https://t3.codes/download)",
    "docs/user/terminal.md": "[Android](https://play.google.com/store/apps/details?id=x)",
    // The licence is allowed on this page; its neighbour is not, and neither is the licence elsewhere.
    "docs/user/faq.md": "[Readme](https://github.com/pingdotgg/t3code/blob/main/README.md)",
    "docs/user/tools.md": "[License](https://github.com/pingdotgg/t3code/blob/main/LICENSE)",
    // A page upstream adds, without a name of its product in it.
    "docs/user/new-link.md": "[More](https://github.com/pingdotgg/t3code/issues)",
  };
  const files = Object.fromEntries(
    Object.entries(links).map(([file, link]) => [
      file,
      `${file.endsWith("/new-link.md") ? "# Widgets\n" : read(file)}\n${link}\n`,
    ]),
  );
  const { stops } = applyWith(files, "--names", "--check");
  NodeAssert.deepEqual(
    stops.flatMap((place) => /^(\S+): sends our users/.exec(place)?.[1] ?? []).sort(),
    Object.entries(files)
      .map(([file, text]) => `${file}:${text.split("\n").length - 1}`)
      .sort(),
  );
});

NodeTest.test("a refused service start asks for an update and a restart by our command", () => {
  const file = "apps/server/src/cli/servicePreflight.ts";
  const source = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
  const built = renameText(applySites(file, source).text, readForkSettings(), []).text;
  NodeAssert.match(built, /updateCommand: `shipdiff update \$\{[\w.]+\} --yes /);
  NodeAssert.match(built, /restartCommand: `shipdiff service restart /);
});

type Load = (id: string) => string | null;

NodeTest.test("every translated sentence with a system name is renamed and still found", () => {
  const names = [...readForkBrandNames(), ...readForkSettings()];
  const plugin = forkBrandPlugin();
  const source = (plugin.load as unknown as Load)("\0fork-brand:hash:upstream") ?? "";
  const back = NodeVM.compileFunction(
    `${source.replace(/^(?:import|export \*) .*$/gm, "").replace("export function", "function")}
    return back;`,
  )() as (value: unknown) => unknown;
  for (const app of ["web", "desktop"]) {
    const folder = NodePath.join(root, `apps/${app}/src/i18n/translations`);
    for (const file of NodeFS.readdirSync(folder)) {
      const text = NodeFS.readFileSync(NodePath.join(folder, file), "utf8");
      const renamed = renameText(text, names, []).text;
      // The project file and upstream's other site keep their names.
      const left = renamed.match(
        /(?<![\w/])t3(?!\.json|\.chat|\w).{0,20}|.{0,9}(?<![\w/])t3code.{0,9}/g,
      );
      NodeAssert.equal(left, null, `${app} ${file}`);
      if (file !== "en.json") continue;
      const upstream = JSON.parse(text) as Record<string, unknown>;
      const ours = JSON.parse(renamed) as Record<string, unknown>;
      const texts = new Set(Object.values(ours).map((value) => JSON.stringify(value)));
      const before = new Set(Object.values(upstream).map((value) => JSON.stringify(value)));
      NodeAssert.equal(texts.size, before.size, "two sentences became one");
      for (const [key, value] of Object.entries(ours)) {
        NodeAssert.deepEqual(
          back(value),
          NodeVM.runInThisContext(`(${JSON.stringify(upstream[key])})`),
        );
      }
    }
  }
});

NodeTest.test("a place that still knows our program by upstream's name is reported", () => {
  for (const text of [
    'program.endsWith("/runtime/launcher/t3")',
    String.raw`/[\\/]versions[\\/]([^\\/]+)[\\/]t3(?:\.exe)?$/`,
    String.raw`path.win32.join(dir, "bin\t3.cmd")`,
    "systemctl --user stop t3code.service",
    '[objects, "tmp_objdir-t3-checkpoint-"]',
  ]) {
    NodeAssert.equal(programNamesLeft(text).length, 1, text);
  }
  for (const text of ["/node_modules/t3", "@t3tools/shared", "/t3/oauth", "~/.t3/x", "a/t3-x"]) {
    NodeAssert.deepEqual(programNamesLeft(text), [], text);
  }
});

NodeTest.test("a name cut in two by an element is reported, before half of it is renamed", () => {
  const names = readForkBrandNames();
  for (const text of [
    '<div class="brand"><strong>T3</strong> Code</div>',
    '<b>T3</b>{" "}\n  <span className="x">Connect</span>',
    "<p>T3&nbsp;Code</p>",
    "<p>T3{' '}Code</p>",
  ]) {
    NodeAssert.equal(cutNames(text, names).length, 1, text);
  }
  for (const text of [
    "<strong>T3 Code</strong>",
    "<p>\n  T3\n  Code\n</p>",
    "<b>T3</b> threads",
    "<i>DXT3</i> Code",
    "<b>T3</b> Codex",
  ]) {
    NodeAssert.deepEqual(cutNames(text, names), [], text);
  }
  // Codex's sign-in page, which upstream wrote so.
  const page = "apps/server/src/provider/codexAuthCallback.raw.html";
  const ours = NodeFS.readFileSync(NodePath.join(root, page), "utf8");
  NodeAssert.match(renameText(ours, names, []).text, /<strong>Ship Different<\/strong>/);
});

NodeTest.test("a download that is still asked for by upstream's name is reported", () => {
  for (const text of [
    'T3_ARCHIVE="t3-$T3_ARCHIVE_VERSION-$T3_PLATFORM_KEY.tar.gz"',
    "`t3-${version}-${platformKey}.zip`",
    "stem=t3-${appVersion}",
    '$stem = "t3-$version-win32-$arch"',
    '"t3-<version>-linux-x64.tar.gz"',
    "`t3-linux-${arch}`",
    '"t3-" + version',
    "t3-1.2.3-linux-x64.tar.gz",
    '"$work/t3-1.2.3"',
    "`t3-${v}-${target}.tar.gz`",
    '"t3-" + name + ".zip"',
    "`t3-${platformKey}-arm64`",
  ]) {
    NodeAssert.equal(downloadNamesLeft(`a\n  ${text}`).length, 1, text);
  }
  for (const text of [
    "`t3-${nextRequestId++}`",
    '"t3-2026.12.19-signed"',
    "shipdiff-$T3_ARCHIVE_VERSION",
    "acp-server-t3-${id}",
    '"t3-write-"',
    '"t3-mac-office-"',
    "`t3-${platform}-${attempt}`",
    '"t3-macos-core-graphics"',
    '"t3-" + session',
  ]) {
    NodeAssert.deepEqual(downloadNamesLeft(text), [], text);
  }
});

NodeTest.test("the running launcher's version is read from our program's path", () => {
  const file = "apps/server/src/cloud/servicePreflight.ts";
  const sites = SITES.get(file) ?? [];
  const end = sites.find(({ to }) => to.endsWith("$/i"))?.to.slice(0, -2) ?? "";
  const path = new RegExp(String.raw`[\\/]versions[\\/]([^\\/]+)${end}`, "i");
  for (const program of [
    "/srv/a/.shipdiff/runtime/versions/0.1.2/shipdiff",
    "/srv/a/.shipdiff/runtime/versions/0.1.2/shipdiff (deleted)",
    String.raw`C:\Users\a\.shipdiff\runtime\versions\0.1.2\shipdiff.exe`,
  ]) {
    NodeAssert.equal(path.exec(program)?.[1], "0.1.2", program);
  }
  NodeAssert.equal(path.exec("/srv/a/.t3/runtime/versions/0.1.2/t3"), null);
});

NodeTest.test("a script the server embeds as text gets our names, and none is left out", () => {
  const folder = "apps/server/src";
  const extension = "packages/provider-pi/src/server/mcpExtension.ts";
  const read = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
  const scripts = Object.fromEntries(
    NodeFS.globSync("**/*.raw.{html,js,mjs,cjs}", { cwd: NodePath.join(root, folder) }).map(
      (file) => [file.replaceAll("\\", "/"), read(`${folder}/${file}`)],
    ),
  );
  const define = {
    __T3CODE_BUILD_CHANNEL__: '"nightly"',
    __T3CODE_SERVER_ASSETS__: JSON.stringify(scripts),
    __T3CODE_PI_MCP_EXTENSION__: JSON.stringify(read(extension)),
  };
  const built = (given: Record<string, string>): Record<string, string> => {
    const { pack } = forkServerSettings({ pack: { define: given } });
    return pack === undefined || Array.isArray(pack) || typeof pack === "function"
      ? {}
      : (pack.define ?? {});
  };
  const ours = built(define);
  const embedded = JSON.parse(ours.__T3CODE_SERVER_ASSETS__ ?? "") as Record<string, string>;
  NodeAssert.deepEqual(Object.keys(embedded), Object.keys(scripts));
  NodeAssert.match(embedded["device/sshDevice.raw.cjs"] ?? "", /homedir\(\), "\.shipdiff"/);
  NodeAssert.doesNotMatch(embedded["device/sshDevice.raw.cjs"] ?? "", /"\.t3"/);
  const pi = JSON.parse(ours.__T3CODE_PI_MCP_EXTENSION__ ?? "") as string;
  NodeAssert.match(pi, /name: "shipdiff-pi-mcp"/);
  NodeAssert.doesNotMatch(pi, /mcp__t3/);
  NodeAssert.equal(ours.__T3CODE_BUILD_CHANNEL__, '"nightly"');

  const { __T3CODE_PI_MCP_EXTENSION__: _extension, ...without } = define;
  NodeAssert.throws(() => built(without), /defines no text __T3CODE_PI_MCP_EXTENSION__/);
  const { "device/sshDevice.raw.cjs": _script, ...others } = scripts;
  NodeAssert.throws(
    () => built({ ...define, __T3CODE_SERVER_ASSETS__: JSON.stringify(others) }),
    /sshDevice\.raw\.cjs is not among the scripts/,
  );
});

NodeTest.test("a site may not write one of our names bare", () => {
  const names = readForkBrandNames();
  const bare = table([{ from: 'name="T3Code"', to: 'name="ShipDiff"' }]);
  NodeAssert.throws(() => placedWords(names, bare), /writes "ShipDiff" with nothing round it/);
});

NodeTest.test("a copied file is emptied, and one that is gone stops the build", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-brand-"));
  try {
    NodeFS.writeFileSync(NodePath.join(directory, "links.json"), '{"app":"com.t3tools.t3code"}');
    const write = (file: string) => {
      const plugin = forkBrandPlugin({ copiedFiles: true, emptied: { [file]: "[]" } });
      const run = plugin.writeBundle as unknown as (
        this: { error: (message: string) => never; info: () => void },
        output: { readonly dir: string },
        bundle: object,
      ) => void;
      run.call({ ...context, info: () => {} }, { dir: directory }, {});
    };
    write("links.json");
    NodeAssert.equal(NodeFS.readFileSync(NodePath.join(directory, "links.json"), "utf8"), "[]");
    NodeAssert.throws(() => write("moved.json"), /moved.json is not in the output/);
  } finally {
    NodeFS.rmSync(directory, { recursive: true });
  }
});

type Transform = (
  this: { error: (message: string) => never },
  code: string,
  id: string,
) => { readonly code: string } | null;

NodeTest.test("the plugin changes a module by its path, and stops on one that moved", () => {
  const root = NodePath.resolve("/build/tree");
  const plugin = forkBrandPlugin({ sites: table([{ from: "t3-x", to: "ours-x" }]), root });
  const transform = plugin.transform as unknown as Transform;
  const run = (code: string, name: string) =>
    transform.call(context, code, NodePath.join(root, name));
  NodeAssert.equal(run("t3-x", "a.ts")?.code, "ours-x");
  NodeAssert.equal(run("t3-x", "b.ts"), null);
  NodeAssert.throws(() => run("moved", "a.ts"), /expected 1 of "t3-x"/);
});

const pageNames = readForkBrandNames();
const ourName = (upstream: string) =>
  pageNames.find((name) => name.upstream === upstream)?.ours ?? NodeAssert.fail(upstream);
const [product, connect, short] = ["T3 Code", "T3 Connect", "T3"].map(ourName);

NodeTest.test("a help page says our names, in sentences nobody has read yet too", () => {
  const page = renamePage(
    "T3 Code's relay is T3 Connect.\nA new T3 thread: `T3CODE_X`.",
    pageNames,
  );
  NodeAssert.equal(
    page.text,
    `${product}'s relay is ${connect}.\nA new ${short} thread: \`T3CODE_X\`.`,
  );
  NodeAssert.deepEqual(undecidedLines(page.text), []);
});

NodeTest.test("a help page says our name where a line ends in the middle of it", () => {
  const text = "- An older T3\n  Code can't tell.\n- With T3\n  Connect\n- A T3\nCodec, T3\nthread";
  NodeAssert.equal(
    renamePage(text, pageNames).text,
    `- An older ${product}\n  can't tell.\n- With ${connect}\n- A ${short}\nCodec, ${short}\nthread`,
  );
});

NodeTest.test(
  "a help page keeps upstream's name where it means upstream, and a script's T3",
  () => {
    const text = [
      "This is an unofficial fork of T3 Code, not of T3 Tools.",
      "const { step } = T3;",
      "Use `T3`, or write `T3.step(…)`. Files import nothing from T3 or Effect.",
      "The license does not cover T3 Code's trademarks.",
    ].join("\n");
    const page = renamePage(text, pageNames);
    NodeAssert.equal(page.text, text);
    NodeAssert.deepEqual(undecidedLines(page.text), []);
  },
);

NodeTest.test(
  "a sentence that may mean upstream's product stays, and is given back with its line",
  () => {
    for (const line of [
      "Get the official T3 Code app.",
      "T3 Code follows upstream.",
      "T3 Code is a trademark.",
      "See pingdotgg for T3 Code.",
      "T3 Code links a T3 Chat plan.",
      "An unofficial build of T3 Code.",
    ]) {
      const page = renamePage(`T3 Code runs here.\n\nFine. ${line} T3 Code ends.`, pageNames);
      const left = `Fine. ${line} ${product} ends.`;
      NodeAssert.equal(page.text, `${product} runs here.\n\n${left}`);
      NodeAssert.deepEqual(undecidedLines(page.text), [`3: ${left}`]);
    }
    // The doubtful word in another sentence says nothing about this one.
    const { text } = renamePage("Ask upstream. T3 Code runs.", pageNames);
    NodeAssert.equal(text, `Ask upstream. ${product} runs.`);
  },
);

NodeTest.test("the recipe for a build from source goes into the folder its clone makes", () => {
  const guide = NodeFS.readFileSync(NodePath.join(root, "docs/user/install.md"), "utf8");
  NodeAssert.match(guide, /\ngit clone https:\/\/github\.com\/[^/\s]+\/(\S+) &&\n {2}cd \1 &&/);
});

NodeTest.test("links follow the headings a new name moved, on this page and on others", () => {
  const slug = (text: string) => text.toLowerCase().replaceAll(" ", "-");
  const faq = renamePage("# T3 Code\n\n## Why T3 Code?\n\n## Same\n\n## Same\n", pageNames);
  NodeAssert.deepEqual(addresses(faq.text), [
    slug(product ?? ""),
    `why-${slug(product ?? "")}`,
    "same",
    "same-1",
  ]);
  const moved = new Map([["faq", faq.moved]]);
  const links = (at: string) =>
    `[a](${at}#why-t3-code) [b](${at}#same-1) [c](https://x.dev/faq.md#why-t3-code)`;
  const ours = (at: string) => links(at).replace("#why-t3-code", `#why-${slug(product ?? "")}`);
  NodeAssert.equal(followHeadings("faq", links(""), moved), ours(""));
  NodeAssert.equal(followHeadings("install", links("./faq.md"), moved), ours("./faq.md"));
  NodeAssert.equal(followHeadings("install", links(""), moved), links(""));
  // A heading inside a block of code is none.
  NodeAssert.deepEqual(addresses("```sh\n# T3 Code\n```\n## One\n"), ["one"]);
});

NodeTest.test("the wrapper hashes a sentence and its context as upstream wrote them", () => {
  const hashSource = NodeVM.compileFunction(
    `${hashWrapper()
      .replace(/^(?:import|export \*) .*$/gm, "")
      .replace("export function", "function")}
    return hashSource;`,
    ["upstreamHashSource"],
  )((input: unknown) => JSON.stringify(input)) as (input: object) => string;
  const sentence = (name: string | undefined) => ({
    source: `${name} runs`,
    context: `In ${name}`,
  });
  NodeAssert.equal(hashSource(sentence(product)), JSON.stringify(sentence("T3 Code")));
});

NodeTest.test("the phone app gets our names after the translation library read upstream's", () => {
  const app = NodePath.join(root, "apps/mobile");
  const babel = NodeModule.createRequire(NodePath.join(app, "package.json"))("@babel/core") as {
    readonly transformSync: (code: string, options: object) => { readonly code: string };
  };
  const seen: Array<string> = [];
  const earlier = () => ({
    visitor: {
      StringLiteral: ({ node }: { readonly node: { readonly value: string } }) => {
        seen.push(node.value);
      },
    },
  });
  const { code } = babel.transformSync(
    [
      'import { hashMessage } from "generaltranslation/id";',
      'f("T3 Code runs", `T3 Code ${n}`, process.env.T3CODE_HOME, "T3 Chat", "@t3tools/x");',
    ].join("\n"),
    {
      babelrc: false,
      configFile: false,
      filename: NodePath.join(app, "src/a.ts"),
      plugins: [earlier, phoneNamesPlugin],
    },
  );
  NodeAssert.ok(seen.includes("T3 Code runs"));
  NodeAssert.ok(code.includes(`"${product} runs"`) && code.includes(`\`${product} \${n}\``), code);
  NodeAssert.ok(code.includes(NodePath.join(root, WRAPPER_FILE)), code);
  NodeAssert.ok(code.includes('"T3 Chat", "@t3tools/x"') && !code.includes("T3CODE_"), code);
});

NodeTest.test("a link to the web app says what the program is", () => {
  const page = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../../apps/web/index.html"),
    "utf8",
  );
  const head = withLinkPreview(page);
  const value = (name: string) =>
    new RegExp(`<meta (?:name|property)="${name}" content="([^"]+)" />`).exec(head)?.[1] ?? "";
  NodeAssert.equal(value("og:title"), "Ship Different");
  NodeAssert.match(value("description"), /^Give AI a folder and a job\. /);
  NodeAssert.equal(value("og:description"), value("description"));
  // The large picture first, and the icon for a chat that has no room for it.
  const pictures = [...head.matchAll(/"og:image" content="https:\/\/app\.[a-z.]+\/([^"]+)"/g)];
  NodeAssert.deepEqual(
    pictures.map(([, file]) => file),
    ["link-1200x630.png", "icon-512x512.png"],
  );
  NodeAssert.equal(value("twitter:card"), "summary_large_image");
  // The build writes the large one: a width and a height in the tags that are not its own, or no file,
  // would go unseen.
  const written: Array<{ readonly fileName: string; readonly source: Buffer }> = [];
  const { generateBundle } = forkLinkPreview();
  NodeAssert.ok(typeof generateBundle === "function");
  Reflect.apply(
    generateBundle,
    { emitFile: (file: (typeof written)[0]) => written.push(file) },
    [],
  );
  NodeAssert.equal(written[0]?.fileName, pictures[0]?.[1]);
  NodeAssert.equal(String(written[0]?.source.readUInt32BE(16)), value("og:image:width"));
  NodeAssert.equal(String(written[0]?.source.readUInt32BE(20)), value("og:image:height"));
  // A browser looks for the character set in the first 1,024 bytes only.
  NodeAssert.ok(head.indexOf("<meta charset=") < 1000);
  NodeAssert.throws(() => withLinkPreview("<html></html>"), /expected one/);
});

NodeTest.test("the security page has our names, and the header keeps its own", () => {
  const names = readForkBrandNames();
  const text =
    "A T3 server and the T3 Connect relay. `T3-Mode-Limit` is sent.\nProblems in the official T3 Code go to them.";
  NodeAssert.equal(
    renamePage(text, names).text,
    "A ShipDiff server and the Ship Different Connect relay. `T3-Mode-Limit` is sent.\nProblems in the official T3 Code go to them.",
  );
});
