import { expect, it } from "vite-plus/test";

import { approvalChangeNotes } from "./approvalFileChange.ts";

it("says what a change takes away, before why no line is shown", () => {
  expect(approvalChangeNotes({ text: "", note: "unshown", replaces: true })).toEqual([
    "A file with the new name exists already. Its text goes.",
    "This card cannot show what would change.",
  ]);
  expect(
    (["differs", "more", "unread"] as const).map((disk) =>
      approvalChangeNotes({ text: "-a", disk }),
    ),
  ).toEqual([
    ["The file on the disk is not what the agent takes it for. Text in it may be lost."],
    ["The file on the disk has more text than the agent names here. The rest may be lost."],
    ["The file on the disk could not be compared with this change."],
  ]);
});
