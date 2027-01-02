// The names in the relay's public description of itself, /openapi.json, which /docs shows. The relay
// is deployed from the source, so no build plugin renames it, and its contract is built into the apps
// too, where a name of ours in the source stops the build. So the finished document is changed, as the
// relay gives it out (applyRelayNames in fork/apply.ts). It runs in the relay: no Node modules here.
import identity from "../identity.json" with { type: "json" };

// Linking an account of upstream's other product, which our relay does not offer. The paths answer as
// before, for an app that asks; they are only not described.
const NOT_OFFERED = /t3chat/i;

// What people read. Everything else in the document is compared by programs: a value, a reference.
const PROSE = new Set(["title", "description", "summary"]);

/** The OpenAPI document with our names, without what this relay does not offer. */
export function ownNames(document: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const paths = Object.entries((document.paths ?? {}) as Record<string, unknown>);
  const offered = paths.filter(([path]) => !NOT_OFFERED.test(path));
  // Longest first: "T3" alone is part of the others. Upstream's other names never become ours.
  const names = [...identity.brand]
    .sort((a, b) => b.upstream.length - a.upstream.length)
    .map(({ upstream, ours }) => ({
      theirs: new RegExp(`\\b${upstream}\\b(?! (?:Chat|Tools)\\b)`, "g"),
      ours,
    }));
  const named = (key: string, value: unknown) =>
    typeof value === "string" && PROSE.has(key)
      ? names.reduce((text, { theirs, ours }) => text.replace(theirs, ours), value)
      : value;
  const text = JSON.stringify({ ...document, paths: Object.fromEntries(offered) }, named);
  return JSON.parse(text) as Record<string, unknown>;
}
