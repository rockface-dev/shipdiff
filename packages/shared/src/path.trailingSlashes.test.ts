import { expect, it } from "vite-plus/test";

import { inlineCodeFilePathCandidate, isMarkdownFileLinkLabel } from "./markdownLinks.ts";
import {
  fileBasename,
  trimTrailingPathSeparators,
  trimTrailingSlashes,
  workspaceRelativeFilePath,
} from "./path.ts";

it("trims slashes, and backslashes only when they separate folders", () => {
  expect(trimTrailingSlashes("/a/b//", false)).toBe("/a/b");
  expect(trimTrailingSlashes("a\\/\\", true)).toBe("a");
  expect(trimTrailingSlashes("a\\/", false)).toBe("a\\");
  expect(trimTrailingSlashes("//", false)).toBe("");
});

// Long enough that looking for the end of the path from every slash would not finish.
it("reads a path with a long run of slashes inside", () => {
  const path = `a${"/".repeat(1_000_000)}b.ts`;
  expect(fileBasename(path)).toBe("b.ts");
  expect(fileBasename(`/${path}`)).toBe("b.ts");
  expect(trimTrailingPathSeparators(path)).toBe(path);
  expect(workspaceRelativeFilePath(`/repo/${path}`, "/repo")).toBe(path);
  expect(inlineCodeFilePathCandidate(path)).toBe(path);
  expect(isMarkdownFileLinkLabel("b.ts", `/${path}`)).toBe(true);
});
