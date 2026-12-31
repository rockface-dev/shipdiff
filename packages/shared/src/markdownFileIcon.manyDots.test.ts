import { expect, it } from "vite-plus/test";

import { resolveMarkdownFileIcon } from "./markdownFileIcon.ts";

// A comment can name such a file. Long enough that joining the rest of the name at each dot would not
// finish.
it("finds the icon of a name with very many dots", () => {
  const dots = "a.".repeat(500_000);
  expect(resolveMarkdownFileIcon(`${dots}ts`)).toBe("typescript");
  expect(resolveMarkdownFileIcon(`${dots}unknown`)).toBe("default");
});
