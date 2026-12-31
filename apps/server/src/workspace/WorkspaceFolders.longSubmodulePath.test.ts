import { assert, it } from "@effect/vitest";

import { parseGitmodulesPaths } from "./WorkspaceFolders.ts";

// A repository's own file. Long enough that looking for the end of the path from every slash would
// not finish.
it("reads a submodule path with a long run of slashes inside", () => {
  const path = `a${"/".repeat(1_000_000)}b`;
  assert.deepEqual(parseGitmodulesPaths(`[submodule "x"]\n\tpath = ${path}//\n`), [path]);
});

it("reads a submodule path that continues over many lines", () => {
  const text = `[submodule "x"]\n\tpath = ${"a\\\n".repeat(1_000_000)}b\n`;
  assert.deepEqual(parseGitmodulesPaths(text), [`${"a".repeat(1_000_000)}b`]);
});
