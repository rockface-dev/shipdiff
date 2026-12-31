import "~/index.css";

import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ApprovalText } from "./ApprovalText";

const card = (change: ProviderApprovalFileChange) =>
  render(
    <div role="group" aria-label="card">
      <ApprovalText text="notes.txt" change={change} />
    </div>,
  );

it("says above the names where a file outside the thread's folder really lies", async () => {
  await using screen = await card({
    text: "",
    note: "unshown",
    outside: ["/srv/a/.ssh/\u202Econfig", "… +3"],
  });
  const group = screen.getByRole("group", { name: "card" });
  await expect.element(group).toBeVisible();
  expect(Array.from(group.element().children, (line) => line.textContent)).toEqual([
    "Outside this thread's folder: /srv/a/.ssh/U+202Econfig",
    "Outside this thread's folder: … +3",
    "notes.txt",
    "This card cannot show what would change.",
  ]);
  expect(group.element().firstElementChild!.className).toContain("text-warning-foreground");
});

it("says nothing of a file inside it", async () => {
  await using screen = await card({ text: "-a\n+b" });
  const group = screen.getByRole("group", { name: "card" });
  await expect.element(group).toHaveTextContent("notes.txt-a+b");
  expect(group.element().children).toHaveLength(1);
});
