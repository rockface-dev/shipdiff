import { describe, expect, it } from "vite-plus/test";

import { splitMarkdownDetails } from "./markdownDetails";
import { markdownHtmlContent, markdownHtmlTags } from "./markdownDocument";

const found = (content: string) => markdownHtmlTags(content).map((tag) => tag[0]);

describe("markdownHtmlTags", () => {
  it("finds a tag after one that never closes", () => {
    expect(found(`<a "<b>x</b>`)).toEqual(["<b>", "</b>"]);
    expect(found(`<a title="1 > 0" rel='"'>x</a>`)).toEqual([`<a title="1 > 0" rel='"'>`, "</a>"]);
    expect(found(`<!-- " --><i>x<!-- <u>`)).toEqual([`<!-- " -->`, "<i>", "<u>"]);
  });

  // Long enough that reading on from every opener would not finish.
  it.each([
    ["tags", "<a".repeat(500_000)],
    ["tags before a quoted closer", `${"<a ".repeat(300_000)}">"`],
    ["comments", "<!--".repeat(500_000)],
    ["code spans", `<details>\n${"\\`` ".repeat(500_000)}`],
  ])("skips a long run of unclosed %s", (_name, content) => {
    expect(found(content)).toEqual(content.startsWith("<details>") ? ["<details>"] : []);
  });
});

// Long enough that trying again from every character of the run would not finish.
describe("long runs inside a tag or its label", () => {
  it("reads past a long word in a tag", () => {
    expect(markdownHtmlContent(`<img ${"a".repeat(500_000)} src="b.png">`)).toBe("![](<b.png>)");
  });

  it.each([
    ["backslashes", "\\"],
    ["backticks", "`"],
  ])("keeps %s in a link's label", (_name, character) => {
    const label = character.repeat(500_000);
    expect(markdownHtmlContent(`<a href="https://example.com">${label}</a>`)).toBe(
      `[${label}](<https://example.com>)`,
    );
  });

  it("keeps unclosed tags in the summary of a fold", () => {
    const summary = "<".repeat(500_000);
    const markdown = `<details><summary>${summary}</summary>\n\nBody\n\n</details>`;
    expect(splitMarkdownDetails(markdown)).toMatchObject([{ kind: "details", summary }]);
  });
});
