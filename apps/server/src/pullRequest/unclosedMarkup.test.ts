import type {
  PullRequestActivity,
  PullRequestComment,
  PullRequestDetail,
} from "@t3tools/contracts/pullRequest";
import { assert, describe, it } from "@effect/vitest";

import { shortenStatusComment } from "../mcp/toolkits/pullRequests/shortenStatusComment.ts";
import { pullRequestWatchMessage } from "../orchestration-v2/pullRequestWatch.ts";
import { reviewGuideInputFromPullRequest } from "./pullRequestReviewGuideInput.ts";

// Anyone who may comment can write these. Each is long enough that looking for an end from every
// opener would not finish.
const unclosedComments = "<!--".repeat(500_000);

const remark: PullRequestComment = {
  id: "remark",
  kind: "issue-comment",
  author: { login: "reviewer", name: null, avatarUrl: null },
  body: unclosedComments,
  createdAt: "2026-10-02T12:06:00Z",
  url: null,
  path: null,
  reviewState: null,
};

describe("long runs of unclosed markup in a pull request", () => {
  it("are quoted when a watched pull request gets a comment", () => {
    const { text } = pullRequestWatchMessage({
      number: 1,
      url: "https://github.com/o/r/pull/1",
      baseBranch: "main",
      headSha: null,
      report: {
        changes: [{ kind: "remarks", remarks: [remark] }],
        currentFailures: [],
        next: {
          startedAt: remark.createdAt,
          headSha: null,
          failedChecks: [],
          passed: false,
          passedChecks: [],
          remarksThrough: remark.createdAt,
          remarkIds: [],
          conflicting: false,
          wakes: 0,
        },
        exhausted: false,
      },
    });
    assert.include(text, '"<!--<!--');
  });

  it("are quoted in the settled threads of a review guide", () => {
    const { settledReview } = reviewGuideInputFromPullRequest(
      { number: 1, title: "Title", body: "", baseBranch: "main" } as PullRequestDetail,
      {
        comments: [],
        commentCount: 0,
        commentsTruncated: false,
        reviewThreads: [
          {
            id: "thread",
            path: "a.ts",
            line: 1,
            side: "right",
            isResolved: true,
            isOutdated: false,
            comments: [{ ...remark, author: null }],
          },
        ],
        commits: [],
      } satisfies PullRequestActivity,
      "base",
    );
    assert.isTrue(settledReview?.startsWith("- a.ts (resolved, ghost): <!--<!--"));
  });

  it.each([
    ["comments", unclosedComments],
    ["details", "<details ".repeat(250_000)],
  ])("stay in a status comment: %s", (_name, body) => {
    assert.strictEqual(shortenStatusComment(body), body);
  });

  it.each([
    ["summaries", "<summary>".repeat(500_000), "[Details: "],
    ["tags", `<summary>${"<".repeat(500_000)}</summary>`, "[<<<"],
    ["images", `<summary>${"<img ".repeat(200_000)}</summary>`, "[<img <img"],
    ["images with alt text", `<summary>${'<img alt="" '.repeat(20_000)}</summary>`, "[<img alt"],
  ])("do not hold up a collapsed block's summary: %s", (_name, summary, start) => {
    const short = shortenStatusComment(
      `<details>${summary}${"x".repeat(1_000)}</details> <!-- end -->`,
    );
    assert.isTrue(short.startsWith(start));
  });
});
