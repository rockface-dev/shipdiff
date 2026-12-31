import { expect, it } from "vite-plus/test";

import { reviewBody } from "./gitHubPullRequestJson.ts";

// Long enough that looking for an end from every `<!--` would not finish.
it("keeps a dismissed review that is a long run of unclosed HTML comments", () => {
  const review = {
    id: "review",
    kind: "review" as const,
    author: null,
    createdAt: "2026-10-02T12:06:00Z",
    url: null,
    path: null,
    reviewState: "DISMISSED",
  };
  const dismissals = new Map([["review", "Out of date"]]);
  const unclosed = "<!--".repeat(500_000);
  expect(reviewBody({ ...review, body: unclosed }, dismissals)).toBe(unclosed);
  expect(reviewBody({ ...review, body: "<!-- bot -->" }, dismissals)).toBe("Out of date");
});
