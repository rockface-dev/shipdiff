import { describe, expect, it } from "vite-plus/test";

import { approvalCardParts, approvalChangeLines } from "./approvalFileChange.ts";

const drawn = (parts: Parameters<typeof approvalChangeLines>[0]) =>
  approvalChangeLines(parts).map(({ sign, parts: rest }) => [
    sign,
    rest.map(({ text, named }) => (named ? `<${text}>` : text)).join(""),
  ]);

describe("the lines of a file change approval", () => {
  it("keeps each sign apart from the text of its line", () => {
    const text = "@@ 1/2 @@\n same\n-\n+a \u202E- b\n+\u202E";
    expect(drawn(approvalCardParts("notes\n+a.md", { text }).parts)).toEqual([
      ["", "notes⏎+a.md"],
      ["@@", " 1/2 @@"],
      [" ", "same"],
      ["-", ""],
      ["+", "a <U+202E>- b"],
      ["+", "<U+202E>"],
    ]);
  });

  it("says which kind of line the end goes on with when the card itself cuts", () => {
    const text = `+first\n-${"\u202Ea".repeat(10_000)}`;
    const { tail, hiddenLength } = approvalCardParts("notes.md", { text });
    expect(hiddenLength).toBeGreaterThan(0);
    const [[sign, rest], ...others] = drawn(tail) as [[string, string]];
    expect(others).toEqual([]);
    expect(sign).toBe("-");
    expect(rest.startsWith("…")).toBe(true);
  });
});
