import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { createMarkdownRenderer } from "../components/chat/markdownRenderer";
import { htmlBlocks } from "./htmlBlocks";

/** What the window draws for a comment. */
function drawn(comment: string) {
  const renderer = createMarkdownRenderer({
    markdown: { math: false, breaks: true, escapeHtml: false, insights: false, extensions: {} },
    components: {},
    urlTransform: (url) => url,
  });
  const html = renderToStaticMarkup(renderer.element(renderer.parse(comment)));
  return html.replaceAll(' dir="ltr"', "");
}

it("draws two hundred tags inside each other as they are written", () => {
  const nested = `${"<b>".repeat(200)}x${"</b>".repeat(200)}`;
  expect(drawn(`${nested} y`)).toBe(`<p>${nested} y</p>`);
});

// Anyone who may comment can write these.
it.each([1_000, 100_000])("draws what is inside and after %i tags inside each other", (count) => {
  const html = drawn(`${"<b>".repeat(count)}x${"</b>".repeat(count)} <i>y</i>\n\nz`);
  expect(html.endsWith(" <i>y</i></p>\n<p>z</p>")).toBe(true);
  expect(html.replace(/<\/?b>/g, "")).toBe("<p>x <i>y</i></p>\n<p>z</p>");
  expect(/^<p>((?:<b>)+)/.exec(html)![1]!.length).toBe("<b>".length * 256);
});

it("closes only what is open, past the deepest element", () => {
  const html = drawn(`${"<b>".repeat(300)}<i>x</i><u>y</b>z</u></i>${"</b>".repeat(299)}<i>w</i>`);
  expect(html.replace(/<\/?[bu]>/g, "")).toBe("<p><i></i>xyz<i>w</i></p>");
  expect(html.endsWith("</b><i>w</i></p>")).toBe(true);
});

it("shows thousands of `<a>` as text past the deepest element", () => {
  const html = drawn(`${"<b>".repeat(256)}${"<a>".repeat(100_000)}x`);
  expect(html.replace(/<\/?b>/g, "")).toBe(`<p>${"&lt;a&gt;".repeat(100_000)}x</p>`);
});

// Long enough that looking through all open tags at each new one would not finish.
it("finds the end of a block of very many tags inside each other", () => {
  const html = `${"<div>".repeat(400_000)}x${"</div>".repeat(400_000)}`;
  const blocks = htmlBlocks(html, () => ({ end: html.length, size: 0 }));
  expect(blocks).toMatchObject([{ tagName: "div", start: 0, end: html.length }]);
});
