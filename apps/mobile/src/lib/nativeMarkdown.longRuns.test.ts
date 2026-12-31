import { describe, expect, it } from "vite-plus/test";

import { nativePullRequestMarkdown } from "../features/pull-requests/pullRequestAutolinks";
import { parseMarkdownDocument, type MarkdownNode } from "./markdownDocument";
import { nativeMarkdown } from "./nativeMarkdownStream";

/** What a comment on a pull request goes through before the native renderer draws it. */
const drawn = (comment: string) =>
  nativeMarkdown(nativePullRequestMarkdown(comment, () => [], true).markdown, {
    fileLink: undefined,
    math: false,
  }).markdown;

const urls = (node: MarkdownNode): string[] =>
  node.type === "link" ? [node.url] : "children" in node ? node.children.flatMap(urls) : [];
const linked = (comment: string) => urls(parseMarkdownDocument(comment));

const run = (piece: string, length = 200_000) => piece.repeat(length / piece.length);

describe("addresses", () => {
  it("ends an address before its last signs only", () => {
    expect(linked("https://a.com/b..c). x")).toEqual(["https://a.com/b..c"]);
    expect(linked("https://a.com/(b)_c&amp;. www.a_b.c.de..")).toEqual([
      "https://a.com/(b)_c",
      "http://www.a_b.c.de",
    ]);
    expect(linked("www.a._b.c www.x_.y.z /a.b@c.de a@b.c1@d.ef")).toEqual([
      "http://www.x_.y.z",
      "mailto:b@c.de",
      "mailto:b.c1@d.ef",
    ]);
    expect(linked("[www.a.b] www.c.d")).toEqual(["http://www.a.b", "http://www.c.d"]);
  });

  // Anyone who may comment can write these. Long enough that reading the run again from each of its
  // signs would not finish.
  it.each([".", ")", "_", "*", "]", "~", ":", "&a;"])(
    "draws an address and a long run of %s",
    (sign) => {
      const comment = `https://a.com/a${run(sign)}x`;
      expect(drawn(comment)).toBe(`<${comment}>`);
    },
  );

  it("draws dots in the name of an address", () => {
    const comment = `https://a${run(".")}x`;
    expect(drawn(comment)).toBe(`<${comment}>`);
  });

  it.each([
    ["names with an underscore", run("www._")],
    ["dots in a bracket", `[https://a.com/${run(".")}x`],
    ["dots before an @", `/${run("a.", 800_000)}@b.c1`],
  ])("draws %s", (_name, comment) => {
    expect(drawn(comment)).toBe(comment);
  });
});

describe("long runs of one sign", () => {
  it.each([".", "+", "-", "_", "a."])("draws %s", (sign) => {
    const comment = `${run(sign, 600_000)}x`;
    expect(drawn(comment)).toBe(comment);
  });

  it.each(["<!--", "<?", "<!a", "<![CDATA["])("draws %s inside a line, never closed", (opening) => {
    const comment = `a${run(opening)}`;
    expect(drawn(comment)).toBe(comment);
    expect(drawn(`a <?b?> <!c> ${opening}`)).toBe(`a <?b?> <!c> ${opening}`);
  });

  it("draws a code span of many short lines", () => {
    const code = run(" x\n", 900_000);
    const paragraph = parseMarkdownDocument(`\`${code}z\``).children[0]!;
    expect("children" in paragraph && paragraph.children).toMatchObject([
      { type: "inlineCode", value: `${code}z` },
    ]);
  });

  it("draws many short lines after a list item", () => {
    const lines = `- a\n${run("a\n", 130_000)}b`;
    const list = parseMarkdownDocument(lines).children;
    expect(list).toMatchObject([{ type: "list", position: { end: { offset: lines.length } } }]);
  });
});

describe("emphasis inside emphasis", () => {
  it("keeps a hundred", () => {
    const comment = "*a ".repeat(100) + "a*".repeat(100);
    expect(drawn(comment)).toBe(comment);
  });

  // Our own reader pairs 500 in a paragraph, from the inside. Of these the outer hundred are kept.
  it.each(["*", "_"])("draws two long runs of %s, and the signs past a hundred as text", (sign) => {
    const text = (count: number) => `\\${sign}`.repeat(count);
    const kept = sign.repeat(200);
    const long = sign.repeat(100_000);
    expect(drawn(`${long}x${long}`)).toBe(
      `${text(99_000)}${kept}${text(800)}x${text(800)}${kept}${text(99_000)}`,
    );
  });

  it.each([
    ["in a line", "", ""],
    ["in a link", "[", "](b)"],
    ["in a picture", "![", "](b)"],
  ])("draws tens of thousands %s as text", (_name, before, after) => {
    for (const [open, close] of [
      ["*a ", "a*"],
      ["~~a ", "a~~"],
    ] as const) {
      const comment = open.repeat(30_000) + close.repeat(30_000);
      const text = comment.replaceAll(/[*~]/g, "\\$&");
      expect(drawn(before + comment + after)).toBe(before + text + after);
    }
  });

  // Outside the basic plane a character is two units long, of which one alone is no punctuation.
  it.each(["😀", "\u{10100}"])("counts the signs beside %s", (character) => {
    const comment = `${character}_a `.repeat(10_000) + `b_${character} `.repeat(10_000);
    expect(drawn(`${comment}c`)).toBe(`${comment.replaceAll("_", "\\_")}c`);
  });
});

describe("pictures inside pictures", () => {
  it("keeps a hundred", () => {
    const comment = `${"![".repeat(100)}x${"](b)".repeat(100)}`;
    expect(drawn(comment)).toBe(comment);
  });

  it("shows what is around these as text", () => {
    const ends = `x${"](b)".repeat(20_000)}`;
    expect(drawn("![".repeat(20_000) + ends)).toBe("!\\[".repeat(19_900) + "![".repeat(100) + ends);
  });

  // With and without a definition and a footnote, for which each label around another is read.
  it.each(["", "\n\n[q]: c\n\n[^q]: d"])(
    "shows those without an address as text, before %j",
    (after) => {
      const ends = `x${"]".repeat(66_000)}${after}`;
      expect(drawn("![".repeat(66_000) + ends)).toBe("!\\[".repeat(66_000) + ends);
    },
  );
});

describe("links inside links", () => {
  it("draws the innermost, and the others as text", () => {
    const comment = `${"[".repeat(40_000)}x${"](b)".repeat(40_000)}`;
    expect(linked(comment)).toEqual(["b"]);
    expect(drawn(comment)).toBe(comment);
  });
});

describe("quotes and lists inside each other", () => {
  it("keeps a hundred", () => {
    const comment = `${"> ".repeat(100)}*x*`;
    expect(drawn(comment)).toBe(comment);
    expect(drawn(`\`\`\`\n${">".repeat(200)}\n\`\`\``)).toBe(`\`\`\`\n${">".repeat(200)}\n\`\`\``);
  });

  it.each([
    [">", ">"],
    ["> ", ">"],
    ["- ", "-"],
    ["+ ", "+"],
    ["> - ", ">"],
  ])("shows the markers of %j after that as text", (piece, sign) => {
    const comment = `${run(piece)}x`;
    const kept = piece.repeat(100 / (piece.length > 2 ? 2 : 1)).length;
    expect(comment.slice(kept)).toMatch(new RegExp(`^[${sign}]`));
    expect(drawn(comment)).toBe(`${comment.slice(0, kept)}\\${comment.slice(kept)}`);
  });

  it("escapes a number's own sign, and each line of the paragraph", () => {
    expect(drawn(`${"1. ".repeat(101)}x`)).toBe(`${"1. ".repeat(100)}1\\. x`);
    const line = ">".repeat(101);
    expect(drawn(`${line}a\n${line}b`)).toBe(`${">".repeat(100)}\\>a\n${">".repeat(100)}\\>b`);
  });

  it.each(["\n", "\r", "\r\n"])("finds the lines of a paragraph that end with %j", (end) => {
    const quotes = ">".repeat(100);
    expect(drawn(`${quotes}a${end}${quotes}> b`)).toBe(`${quotes}a${end}${quotes}\\> b`);
    expect(drawn(`${quotes}a${end}${quotes}-`)).toBe(`${quotes}a${end}${quotes}-`);
  });

  it("escapes a sign at the end of a line, and in the title of a link's address", () => {
    const quotes = "> ".repeat(100);
    expect(drawn(`${quotes}-`)).toBe(`${quotes}\\-`);
    expect(drawn(`${quotes}[a]: b "c\n${quotes}> d"`)).toBe(`${quotes}[a]: b "c\n${quotes}\\> d"`);
  });

  it("escapes what goes deeper by its indent on later lines", () => {
    const first = `${"- ".repeat(90)}a`;
    const second = `${" ".repeat(180)}${"- ".repeat(10)}`;
    const third = " ".repeat(200);
    expect(drawn(`${first}\n\n${second}- b\n${third}- c`)).toBe(
      `${first}\n\n${second}\\- b\n${third}\\- c`,
    );
  });
});
