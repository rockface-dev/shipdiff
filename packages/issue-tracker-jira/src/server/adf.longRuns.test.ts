import { expect, it } from "@effect/vitest";

import { adfToMarkdown } from "./adf.ts";

const doc = (type: string, text: string, marks?: ReadonlyArray<object>) => ({
  type: "doc",
  content: [{ type, content: [{ type: "text", text, ...(marks ? { marks } : {}) }] }],
});

it("keeps spaces at the edges outside the marks, and escapes a heading's last `#`", () => {
  expect(adfToMarkdown(doc("paragraph", " \ta b ", [{ type: "strong" }]))).toBe(" \t**a b** ");
  expect(adfToMarkdown(doc("paragraph", "x", [{ type: "code" }]))).toBe("`x`");
  expect(adfToMarkdown(doc("paragraph", " x ", [{ type: "code" }]))).toBe("`  x  `");
  expect(adfToMarkdown(doc("paragraph", " x", [{ type: "code" }]))).toBe("` x`");
  expect(adfToMarkdown(doc("heading", "a # b##"))).toBe("# a # b\\##");
});

// Long enough that trying the text's end from every character of the run would not finish.
it("reads long runs of spaces and `#` in a description", () => {
  const spaces = `a${" ".repeat(1_000_000)}b`;
  expect(adfToMarkdown(doc("paragraph", spaces))).toBe(spaces);
  const code = ` ${"a".repeat(1_000_000)}`;
  expect(adfToMarkdown(doc("paragraph", code, [{ type: "code" }]))).toBe(`\`${code}\``);
  const heading = `${"#".repeat(1_000_000)}b`;
  expect(adfToMarkdown(doc("heading", heading))).toBe(`# ${heading}`);
});
