import type { UserConfig } from "vite-plus";

import { SITES, embeddedText } from "./sites.ts";
import { forkBrandPlugin } from "./vite-plugin.ts";

// What something outside this build reads, so it stays as upstream wrote it: the global a saved
// workflow file reads and the messages naming its call; the title that marks Claude's compaction
// copies, which any build may have written.
const keep = ["T3: {", "T3.workflow", "T3 Code (background compaction)"];
// Kept when a build has them: other people's things in packages the server may not bundle
// (upstream's other product, which a theme is named after, its GitHub App and its company).
const keepIfThere = ["T3 Chat", "T3-Chat", "T3 Code for GitHub", "T3 Tools"];
// The client name Codex's service lists models by.
const protect = ['CODEX_CLIENT_NAME = "T3 Code"'];

// The server is packed three times from one configuration. The output the desktop app carries
// and the embedded command line are the whole server; the download's one-file starter is a part.
const forkBrandServer = (options: { readonly whole: boolean }) =>
  forkBrandPlugin({ keep, keepIfThere, protect, partial: !options.whole });

// Upstream's settings read these files and give them to the code as text (a JSON string each), so
// they are no module and never pass the plugin: the scripts in one object, by their path in the
// server's source, and the extension the server writes for Pi.
const SCRIPTS = "__T3CODE_SERVER_ASSETS__";
const SCRIPTS_FOLDER = "apps/server/src/";
const PI_EXTENSION = "__T3CODE_PI_MCP_EXTENSION__";
const PI_EXTENSION_FILE = "packages/provider-pi/src/server/mcpExtension.ts";

// The values the build puts into the server's code, with our names in the files it embeds as text.
function withEmbeddedNames(
  define: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> {
  const value = (key: string): unknown => {
    const text = define?.[key];
    if (typeof text !== "string") {
      throw new Error(`fork-brand: the server's build defines no text ${key}; read what changed`);
    }
    return JSON.parse(text);
  };
  const extension = value(PI_EXTENSION);
  const scripts = Object.entries(Object(value(SCRIPTS)));
  const paths = new Set(scripts.map(([path]) => SCRIPTS_FOLDER + path));
  // One of ours that is embedded some other way would go out with upstream's names.
  for (const file of SITES.keys()) {
    if (/\.raw\.\w+$/.test(file) && !paths.has(file)) {
      throw new Error(`fork-brand: ${file} is not among the scripts in ${SCRIPTS}`);
    }
  }
  const renamed = scripts.map(([path, text]) => [
    path,
    embeddedText(SCRIPTS_FOLDER + path, String(text)),
  ]);
  return {
    ...(define as Record<string, string>),
    [SCRIPTS]: JSON.stringify(Object.fromEntries(renamed)),
    [PI_EXTENSION]: JSON.stringify(embeddedText(PI_EXTENSION_FILE, String(extension))),
  };
}

/** Upstream's build settings of the server, with ours around them (applyBuildSettings in fork/apply.ts). */
export function forkServerSettings(upstream: UserConfig): UserConfig {
  const { pack } = upstream;
  if (pack === undefined || Array.isArray(pack)) {
    throw new Error("fork-brand: the server is no longer packed by one job; read what changed");
  }
  return {
    ...upstream,
    pack: {
      ...pack,
      define: withEmbeddedNames(pack.define),
      plugins: [
        pack.plugins,
        // "1" is the one-file starter of the download, as upstream's settings read it.
        forkBrandServer({ whole: process.env.T3CODE_PACK_EXE !== "1" }),
      ],
    },
  };
}
