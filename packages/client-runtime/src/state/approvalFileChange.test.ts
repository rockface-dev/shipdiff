import { describe, expect, it } from "vite-plus/test";

import {
  approvalCardParts,
  approvalChangeLines,
  approvalChangeNotes,
} from "./approvalFileChange.ts";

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

  it("gives each name its line, unless one of them would pass for a line of the change", () => {
    const names = (detail: string) => {
      const lines = drawn(approvalCardParts(detail, { text: "-old\n+new" }).parts);
      expect(lines.slice(-2)).toEqual([
        ["-", "old"],
        ["+", "new"],
      ]);
      return lines.slice(0, -2);
    };
    expect(names("update /w/a\nadd /w/b\nwrite /")).toEqual([
      ["", "update /w/a"],
      ["", "add /w/b"],
      ["", "write /"],
    ]);
    // From an older server, or a second name that begins with a sign.
    for (const start of ["+", "-", " ", "\\", "@@ "]) {
      expect(names(`/w/a\n${start}safe`)).toEqual([["", `/w/a⏎${start}safe`]]);
    }
  });

  it("says of a file written whole that its old text goes, and of no other", () => {
    const whole = ["The whole file is written. If it exists already, its old text goes."];
    expect(approvalChangeNotes({ text: "@@ write @@\n+a" })).toEqual(whole);
    expect(approvalChangeNotes({ text: "@@ 1/2 /w/a @@\n-a\n@@ 2/2 write /w/b @@\n+b" })).toEqual(
      whole,
    );
    const cut = { hidden: 9, end: "@@ 2/2 write /w/b @@\n+b" };
    expect(approvalChangeNotes({ text: "@@ 1/2 /w/a @@\n-a", cut })).toEqual(whole);
    expect(approvalChangeNotes({ text: "@@ write @@\n+a", note: "earlier" })).toHaveLength(2);
    // An edit, also one whose own text looks like that heading.
    expect(approvalChangeNotes({ text: "@@ -1 +1 @@\n-a\n+@@ write @@" })).toEqual([]);
    expect(approvalChangeNotes({ text: "@@ -1 +1 @@\n+a\u2028@@ write b @@\r@@ write c" })).toEqual(
      [],
    );
    // The heading itself was left out.
    const left = { hidden: 99, end: "@@ 3/3 /w/c @@\n+c", writes: true };
    expect(approvalChangeNotes({ text: "@@ 1/3 /w/a @@\n-a", cut: left })).toEqual(whole);
    expect(approvalChangeNotes(undefined)).toEqual([]);
  });

  it("shows the names alone when no line can be shown", () => {
    const { parts, hiddenLength } = approvalCardParts("/w/a\n/w/b", { text: "", note: "unshown" });
    expect(parts).toEqual([{ text: "/w/a\n/w/b" }]);
    expect(hiddenLength).toBe(0);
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
