import { expect, it } from "vite-plus/test";

import { buildPullRequestCommentContext } from "./pullRequestDetail.logic";

const quoted = (body: string) =>
  buildPullRequestCommentContext(
    { number: 1, url: "https://github.com/o/r/pull/1", reviewThreads: [] },
    {
      kind: "comment",
      comment: {
        id: "remark",
        kind: "issue-comment",
        author: null,
        body,
        createdAt: "2026-10-02T12:06:00Z",
        url: null,
        path: null,
        reviewState: null,
      },
    },
  )?.text;

it("leaves out a line that holds only a comment, with its quote marks", () => {
  expect(quoted("> a\n> <!-- x -->\nb")).toContain("> a\nb");
  expect(quoted("a > <!-- x -->\nb")).toContain("a > \nb");
});

// Long enough that looking for the line's end from every `>` would not finish.
it("quotes a remark with a long run of `>` before a comment", () => {
  const run = `a${">".repeat(500_000)}b`;
  expect(quoted(`${run}\n<!-- x -->\nc`)).toContain(`${run}\nc`);
});
