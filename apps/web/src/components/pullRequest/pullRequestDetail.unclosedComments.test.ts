import { expect, it } from "vite-plus/test";

import { visibleBody } from "./pullRequestDetail.logic";

// Long enough that looking for an end from every `<!--` would not finish.
it("shows a long run of unclosed HTML comments as text", () => {
  const unclosed = "<!--".repeat(500_000);
  expect(visibleBody(unclosed)).toBe(unclosed);
  expect(visibleBody("<!-- marker -->\n")).toBeNull();
});
