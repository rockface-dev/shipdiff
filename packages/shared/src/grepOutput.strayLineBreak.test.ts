import { expect, it } from "vite-plus/test";

import { parseGrepOutput } from "./grepOutput.ts";

// Long enough that rescanning the line from every `:N:` would not finish.
it("reads a heading beside a long line with a stray carriage return", () => {
  const malformed = `1${":1".repeat(500_000)}\rx`;
  expect(parseGrepOutput(`a.ts\n${malformed}`, ".")).toBeUndefined();
  expect(parseGrepOutput(`${malformed}\n2:3:needle`, ".")).toEqual([
    { fileName: malformed, line: 2, preview: "3:needle" },
  ]);
});
