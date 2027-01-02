// oxlint-disable effecttsgo/node-builtin-import -- Vite's build plugin runs before an Effect runtime exists.
// What a chat or a search shows of a link to the web app. Upstream's page has a title and no more.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Plugin } from "vite-plus";

/** What the program is, in one sentence: the repository's front page begins with it too. */
export const WHAT_IT_IS =
  "One place for your coding agents: they run on your own computer, and you can reach them from another one or from your phone.";

// The tags go right behind this one: it must stand at the page's start, and some chats read no further
// than the long scripts that follow.
const CHARSET = '<meta charset="UTF-8" />';

/** The page with its description, and a preview with the app's own icon. */
export function withLinkPreview(html: string): string {
  if (html.split(CHARSET).length !== 2) {
    throw new Error(`fork-link-preview: expected one ${CHARSET} in the page`);
  }
  const { domain, names } = JSON.parse(
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "../identity.json"), "utf8"),
  ) as { readonly domain: string; readonly names: { readonly productLabel: string } };
  const tags = [
    `name="description" content="${WHAT_IT_IS}"`,
    'property="og:type" content="website"',
    `property="og:title" content="${names.productLabel}"`,
    `property="og:description" content="${WHAT_IT_IS}"`,
    // A chat takes a full address only. The hosted web app has the icon of its release there.
    `property="og:image" content="https://app.${domain}/icon-512x512.png"`,
    'property="og:image:width" content="512"',
    'property="og:image:height" content="512"',
    `property="og:image:alt" content="The ${names.productLabel} icon"`,
    'name="twitter:card" content="summary"',
  ];
  return html.replace(CHARSET, () =>
    [CHARSET, ...tags.map((tag) => `<meta ${tag} />`)].join("\n    "),
  );
}

export function forkLinkPreview(): Plugin {
  return {
    name: "fork:link-preview",
    apply: "build",
    // The build has a second page, which shows a book inside the app.
    transformIndexHtml: (html, { path }) => (path === "/index.html" ? withLinkPreview(html) : html),
  };
}
