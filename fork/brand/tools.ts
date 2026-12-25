// oxlint-disable effecttsgo/node-builtin-import -- Vite's build plugin runs before an Effect runtime exists.
// The tools the app gives agents: upstream's begin with "t3_", ours with the prefix in
// fork/identity.json. Agents show these names, so the build plugin renames them wherever they stand
// in a built file. Which words are tools is read from upstream's own table, so a new one needs no
// work here. Why and how: fork/README.md, "Names the system keeps".
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { SettingName } from "./settings.ts";

export const TOOL_TABLE = "packages/shared/src/t3McpToolPresentation.ts";
const UPSTREAM = "t3_";

/**
 * The names in upstream's table as few patterns: "t3_thread_" for every tool about threads, which
 * is also how code builds a name (`t3_queue_${action}`) and how a sentence writes a family
 * (`t3_thread_*`), and a tool of one word ("t3_feedback") whole.
 */
export function toolNames(table: string, ours: string): ReadonlyArray<SettingName> {
  const tools = [...table.matchAll(/^ {2}t3_([a-z0-9_]+): tool\(/gm)].map(([, name = ""]) => name);
  if (tools.length === 0) throw new Error(`${TOOL_TABLE}: no tool's definition is found`);
  const families = new Set(tools.filter((n) => n.includes("_")).map((n) => n.split("_", 1)[0]));
  return [
    ...[...families].map((family) => ({ name: `${family}_`, prefix: true })),
    ...tools.filter((name) => !name.includes("_")).map((name) => ({ name, prefix: false })),
  ].map(({ name, prefix }) => ({
    upstream: `${UPSTREAM}${name}`,
    ours: `${ours}${name}`,
    prefix,
    afterServer: true,
  }));
}

/** The files that define the tools the server registers, by any means: "Tool.make", a constant. */
export const isToolSource = (file: string) =>
  file.startsWith("apps/server/src/mcp/") && /(?<!\.(?:test|testkit))\.ts$/.test(file);

/**
 * The tools that `source`, one of those files, names and `names` does not rename. The server would
 * offer such a tool under upstream's name and, as it hides those, list it nowhere.
 */
export function toolsWithoutName(
  source: string,
  names: ReadonlyArray<SettingName>,
): ReadonlyArray<string> {
  const written = [...source.matchAll(/["'`](t3_[a-z0-9_]+)["'`]/g)].map(([, name = ""]) => name);
  return [...new Set(written)].filter(
    (name) =>
      !names.some(({ upstream, prefix }) =>
        prefix === true ? name.startsWith(upstream) : name === upstream,
      ),
  );
}

export const readToolNames = (root: string, ours: string) =>
  toolNames(NodeFS.readFileSync(NodePath.join(root, TOOL_TABLE), "utf8"), ours);
