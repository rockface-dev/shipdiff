import "~/index.css";

import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { TimelineRowCtx, type TimelineRowSharedState } from "./timelineRowContext";

const row = { respondingRequestIds: [], canOperateThread: true } as Partial<TimelineRowSharedState>;

/** The card of a waiting "Edit", from the records a thread holds. */
async function renderCard(fileChange?: ProviderApprovalFileChange) {
  const requestId = RuntimeRequestId.make("edit-approval");
  const nodeId = NodeId.make("edit-approval-node");
  const at = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
  const { approvals } = derivePendingThreadRequests({
    runtimeRequests: [
      {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "file-change",
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: ProviderSessionId.make("session"),
        },
        createdAt: at,
        resolvedAt: null,
      },
    ],
    turnItems: [
      {
        id: TurnItemId.make("edit-approval-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "waiting",
        title: null,
        startedAt: at,
        completedAt: null,
        updatedAt: at,
        type: "approval_request",
        requestId,
        requestKind: "file-change",
        prompt: "notes/release.md",
        ...(fileChange === undefined ? {} : { fileChange }),
      },
    ],
  });
  return render(
    <TimelineRowCtx value={row as TimelineRowSharedState}>
      <TimelinePendingApprovalRow approval={approvals[0]!} />
    </TimelineRowCtx>,
  );
}

it("shows the old and the new lines before the answer", async () => {
  await using screen = await renderCard({ text: " # Notes\n-old line\n+new\u202E line" });
  const detail = screen.getByLabelText("File change", { exact: true });
  await expect.element(detail).toBeVisible();
  expect(Array.from(detail.element().children, (line) => line.textContent)).toEqual([
    "notes/release.md",
    " # Notes",
    "-old line",
    "+newU+202E line",
  ]);
});

it("sets the wrapped rest of a line in, out of the column of the signs", async () => {
  const line = `+Run the cleanup job ${"every night and ".repeat(20)}- never delete the logs`;
  await using screen = await renderCard({
    text: line,
    cut: { hidden: 9, end: `-…${line.slice(1)}\n+last` },
  });
  const card = screen.getByRole("group", { name: "File change approval" });
  await expect.element(card).toBeVisible();
  const lines = Array.from(
    card.element().querySelectorAll("[data-approval-detail] > *"),
    (block) => {
      const range = document.createRange();
      range.selectNodeContents(block);
      const rects = Array.from(range.getClientRects());
      const column = Math.min(...rects.map((rect) => rect.left));
      const first = Math.min(...rects.map((rect) => rect.top));
      const rest = rects.filter((rect) => rect.top > first + 5).map((rect) => rect.left - column);
      return { sign: block.textContent?.[0], rest };
    },
  );
  expect(lines.map(({ sign, rest }) => [sign, rest.length > 0])).toEqual([
    ["n", false],
    ["+", true],
    ["-", true],
    ["+", false],
  ]);
  for (const { rest } of lines) for (const inset of rest) expect(inset).toBeGreaterThan(8);
});

it("says how much of a long change is missing, and shows its end", async () => {
  await using screen = await renderCard({
    text: "@@ write @@\n+first",
    cut: { hidden: 1_234_567, end: "+last" },
  });
  const card = screen.getByRole("group", { name: "File change approval" });
  const missing = "… 1,234,567 characters in the middle are not shown. The text ends with:";
  await expect.element(card.getByText(missing, { exact: true })).toBeVisible();
  expect(card.element().querySelector('[data-approval-detail="end"]')!.textContent).toBe("+last");
  const whole = "The whole file is written. If it exists already, its old text goes.";
  await expect.element(card.getByText(whole, { exact: true })).toBeVisible();
});

it("says that it cannot show the change, under the names as they always looked", async () => {
  await using screen = await renderCard({ text: "", note: "unshown" });
  const card = screen.getByRole("group", { name: "File change approval" });
  await expect
    .element(card.getByText("This card cannot show what would change.", { exact: true }))
    .toBeVisible();
  const detail = screen.getByLabelText("File change", { exact: true });
  expect(detail.element().textContent).toBe("notes/release.md");
  expect(detail.element().className).toContain("font-sans");
});

it("says that a change was sent earlier, beside its lines", async () => {
  await using screen = await renderCard({ text: "+new", note: "earlier" });
  const card = screen.getByRole("group", { name: "File change approval" });
  await expect
    .element(
      card.getByText("The agent sent this change earlier. It may not be all of it.", {
        exact: true,
      }),
    )
    .toBeVisible();
  expect(card.element().querySelector("[data-approval-detail]")!.textContent).toBe(
    "notes/release.md+new",
  );
});

it("looks as before when the server sends no change", async () => {
  await using screen = await renderCard();
  const detail = screen.getByLabelText("File change", { exact: true });
  await expect.element(detail).toHaveTextContent("notes/release.md");
  expect(detail.element().className).toContain("font-sans");
});
