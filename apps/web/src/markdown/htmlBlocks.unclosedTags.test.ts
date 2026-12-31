import { expect, it } from "vite-plus/test";

import { tagReader } from "./htmlBlocks";
import { markdownHtmlComments, wordsHast } from "./wordsHast";

function tags(html: string) {
  const tagAt = tagReader(html);
  const found: string[] = [];
  for (let at = html.indexOf("<"); at >= 0;) {
    const tag = tagAt(at)?.[0];
    if (tag !== undefined) found.push(tag);
    at = html.indexOf("<", at + (tag?.length ?? 1));
  }
  return found;
}

it("reads the tags after and inside one that never closes", () => {
  expect(tags(`<a =<b><i x='1>0'/>`)).toEqual(["<b>", "<i x='1>0'/>"]);
  expect(tags(`<a x="<b>" "<i>`)).toEqual(["<b>", "<i>"]);
  expect(tags("<!-- a --><!-- <b><?c <!d>")).toEqual(["<!-- a -->", "<!-- <b>", "<!d>"]);
  expect(tags("<a x <b y = <i>")).toEqual(["<i>"]);
});

it("reads a long run of `<` before one `>`", () => {
  expect(tags(`${"<".repeat(3_000_000)}>`)).toEqual([]);
});

it("finds a long run of unclosed comments", () => {
  const unclosed = "<!--".repeat(300_000);
  const comments = markdownHtmlComments(`<!-- a -->\n\n${unclosed}`);
  expect(comments.slice(0, 2)).toEqual([
    { start: 0, end: 10 },
    { start: 12, end: 12 + unclosed.length },
  ]);
});

// Anyone who may comment can write these. Each is long enough that reading on from every opener
// would not finish.
it.each([
  ["tags", `<!-- ${"<a ".repeat(300_000)}`],
  ["tags before a quote", `<!-- ${"<a ".repeat(300_000)}"`],
  ["tags with a value", `<!-- ${'<a x="" '.repeat(100_000)}"`],
  ["blocks", `${"<details ".repeat(100_000)}"`],
  ["comments", "<!--".repeat(300_000)],
  ["instructions", `<!-- ${"<?".repeat(500_000)}`],
])("renders a long run of unclosed %s", (_name, markdown) => {
  const root = wordsHast(`${markdown}\n\na`, {
    math: false,
    breaks: true,
    escapeHtml: false,
    insights: false,
    extensions: {},
  });
  expect(root.type).toBe("root");
});
