// oxlint-disable effecttsgo/node-builtin-import -- Vite's build plugin runs before an Effect runtime exists.
// What a chat or a search shows of a link to the web app. Upstream's page has a title and no more.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Plugin } from "vite-plus";

/** What we say the program is, everywhere: the line, the one under it, and a plain sentence. */
export const TAGLINE = "Give AI a folder and a job.";
export const UNDER_IT = "Use the AI you already have. Switch whenever you like.";
export const WHAT_IT_IS =
  "It runs on your own computer, and you can reach it from another one or from your phone.";

// Drawn by render-icons.ts. The build itself puts it beside the page that names it: a picture that is
// missing would go unseen, because the hosted app answers such an address with its page.
const PICTURE = "link-1200x630.png";

// The tags go right behind this one: it must stand at the page's start, and some chats read no further
// than the long scripts that follow.
const CHARSET = '<meta charset="UTF-8" />';

/** The page with its description, and a preview with our picture. */
export function withLinkPreview(html: string): string {
  if (html.split(CHARSET).length !== 2) {
    throw new Error(`fork-link-preview: expected one ${CHARSET} in the page`);
  }
  const { domain, names } = JSON.parse(
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "../identity.json"), "utf8"),
  ) as { readonly domain: string; readonly names: { readonly productLabel: string } };
  const description = `${TAGLINE} ${UNDER_IT} ${WHAT_IT_IS}`;
  const tags = [
    `name="description" content="${description}"`,
    'property="og:type" content="website"',
    `property="og:title" content="${names.productLabel}"`,
    `property="og:description" content="${description}"`,
    // A chat takes a full address only, and the first picture it can use. One that has room for a small
    // one only cuts the large one, or takes the icon.
    `property="og:image" content="https://app.${domain}/${PICTURE}"`,
    'property="og:image:width" content="1200"',
    'property="og:image:height" content="630"',
    `property="og:image:alt" content="${names.productLabel}: ${TAGLINE}"`,
    `property="og:image" content="https://app.${domain}/icon-512x512.png"`,
    'property="og:image:width" content="512"',
    'property="og:image:height" content="512"',
    `property="og:image:alt" content="The ${names.productLabel} icon"`,
    'name="twitter:card" content="summary_large_image"',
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
    generateBundle() {
      const source = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "icons/files/shared", PICTURE),
      );
      this.emitFile({ type: "asset", fileName: PICTURE, source });
    },
  };
}
