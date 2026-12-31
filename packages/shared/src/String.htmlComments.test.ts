import { expect, it } from "vite-plus/test";

import { replaceHtmlComments } from "./String.ts";

it("replaces closed comments and keeps an unclosed one as text", () => {
  expect(replaceHtmlComments("a<!-- x\ny -->b<!---->c", " ")).toBe("a b c");
  expect(replaceHtmlComments("<!-- a <!-- b --> c -->", "")).toBe(" c -->");
  expect(replaceHtmlComments("a<!-- b --><!-- c", "")).toBe("a<!-- c");
  // `<!-->` does not close itself here.
  expect(replaceHtmlComments("a<!-->b", "")).toBe("a<!-->b");
});

// Long enough that looking for an end from every `<!--` would not finish.
it("leaves a long run of unclosed comments as it is", () => {
  const unclosed = "<!--".repeat(500_000);
  expect(replaceHtmlComments(unclosed, "")).toBe(unclosed);
});
