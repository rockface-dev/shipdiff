import { expect, it } from "vite-plus/test";

import { wordsHast } from "./wordsHast";

const render = (markdown: string) =>
  wordsHast(markdown, {
    math: false,
    breaks: true,
    escapeHtml: false,
    insights: false,
    extensions: {},
  }).children[0];

const lines = (markdown: string) => {
  const paragraph = render(markdown);
  return paragraph?.type === "element"
    ? paragraph.children.map((node) => (node.type === "text" ? node.value : node.type))
    : [];
};

const picture = (srcSet: string) =>
  JSON.stringify(
    render(
      `<picture><source media="(prefers-color-scheme: dark)" srcset="${srcSet}"><img src="a.png"></picture>`,
    ),
  );

it("drops spaces before a line break, and commas after a picture's address", () => {
  expect(lines("a  b \nc")).toEqual(["a  b", "element", "\nc"]);
  expect(picture("b,c.png,,")).toContain('"dataDarkSrc":"b,c.png"');
});

// Long enough that looking for the end from every character of the run would not finish.
it("renders long runs of spaces in a line and of commas in a picture's address", () => {
  const line = `a${" ".repeat(500_000)}b`;
  expect(lines(`${line}\nc`)).toEqual([line, "element", "\nc"]);
  const address = `b${",".repeat(500_000)}.png`;
  expect(picture(address)).toContain(`"dataDarkSrc":"${address}"`);
});
