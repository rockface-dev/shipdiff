import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import { msg } from "gt-i18n";
import {
  type ApprovalTextPart,
  type ApprovalTextScan,
  approvalTextParts,
} from "./threadRequests.ts";

const WHOLE = {
  length: Number.POSITIVE_INFINITY,
  namedRuns: Number.POSITIVE_INFINITY,
  tailLength: 0,
  tailNamedRuns: 0,
};

/** What a card says first of all, once for each of these files. */
export const APPROVAL_OUTSIDE = msg("Outside this thread's folder:");

/** The real places of files outside the thread's folder, undrawn characters by name. */
export const approvalOutsidePaths = (change: ProviderApprovalFileChange | undefined) =>
  (change?.outside ?? []).map((path) => approvalTextParts(path).parts);

/** What a card says below the change, or in place of it. */
const APPROVAL_CHANGE_NOTES = {
  unshown: msg("This card cannot show what would change."),
  "too-long": msg("The change is too long to show here."),
  earlier: msg("The agent sent this change earlier. It may not be all of it."),
} satisfies Record<NonNullable<ProviderApprovalFileChange["note"]>, string>;

const WHOLE_FILE = msg("The whole file is written. If it exists already, its old text goes.");

const NEW_NAME_TAKEN = msg("A file with the new name exists already. Its text goes.");

/** How the file on the disk differs from what the agent says it changes. */
const DISK_NOTES = {
  differs: msg("The file on the disk is not what the agent takes it for. Text in it may be lost."),
  more: msg("The file on the disk has more text than the agent names here. The rest may be lost."),
  unread: msg("The file on the disk could not be compared with this change."),
} satisfies Record<NonNullable<ProviderApprovalFileChange["disk"]>, string>;

/** Only after a line break of the server's: a file can hold other ones, such as U+2028. */
const WRITES = /(?:^|\n)@@ (?:\d+\/\d+ )?write /u;

/**
 * What a card says about the change. That a file is written whole stands only in a heading, which
 * no line of a file can pass for: each begins with its sign.
 */
export function approvalChangeNotes(change: ProviderApprovalFileChange | undefined): string[] {
  if (change === undefined) return [];
  const writes =
    change.cut?.writes === true ||
    [change.text, change.cut?.end ?? ""].some((text) => WRITES.test(text));
  return [
    ...(change.replaces ? [NEW_NAME_TAKEN] : []),
    ...(change.disk === undefined ? [] : [DISK_NOTES[change.disk]]),
    ...(writes ? [WHOLE_FILE] : []),
    ...(change.note === undefined ? [] : [APPROVAL_CHANGE_NOTES[change.note]]),
  ];
}

/**
 * What an approval card shows: the request, then the change it asks for. A change the server cut
 * reads like a text the card itself cut: its beginning, how much is left out, and its end.
 */
export function approvalCardParts(
  detail: string,
  change: ProviderApprovalFileChange | undefined,
): ApprovalTextScan {
  if (!change?.text) return approvalTextParts(detail);
  // Each name has its line, but none may begin like a line of the change. An older server also
  // leaves the line breaks inside a name.
  const names = /\n(?:@@|[-+ \\])/u.test(detail) ? detail.replaceAll("\n", "⏎") : detail;
  const text = `${names}\n${change.text}`;
  const beginning = approvalTextParts(text);
  if (change.cut === undefined) {
    const from = beginning.shownLength + beginning.hiddenLength;
    const lineStart = text.lastIndexOf("\n", from - 1) + 1;
    if (beginning.tail.length === 0 || lineStart === from) return beginning;
    // Inside a line, the end first says which kind of line it goes on with, as the server's does.
    return { ...beginning, tail: [{ text: `${text.charAt(lineStart)}…` }, ...beginning.tail] };
  }
  const { hidden, end } = change.cut;
  const length = beginning.length + hidden + end.length;
  return {
    parts: beginning.parts,
    tail: approvalTextParts(end, WHOLE).parts,
    shownLength: beginning.shownLength,
    hiddenLength: length - beginning.shownLength - end.length,
    length,
  };
}

export interface ApprovalChangeLine {
  /** What marks the line: "+", "-", " " when it stays, "@@" for a heading, "" for the request. */
  readonly sign: string;
  readonly parts: ReadonlyArray<ApprovalTextPart>;
}

/**
 * The lines of such a card, each to be drawn as a block of its own whose wrapped rest is set in:
 * in the column of the signs, the rest of a new line could pass for a removed one.
 */
export function approvalChangeLines(
  parts: ReadonlyArray<ApprovalTextPart>,
): ReadonlyArray<ApprovalChangeLine> {
  const lines: Array<{ sign: string; parts: ApprovalTextPart[] }> = [{ sign: "", parts: [] }];
  for (const part of parts) {
    for (const [index, text] of (part.named ? [part.text] : part.text.split("\n")).entries()) {
      if (index > 0) lines.push({ sign: "", parts: [] });
      const line = lines[lines.length - 1]!;
      const starts = !part.named && line.sign === "" && line.parts.length === 0;
      if (starts) line.sign = /^(?:@@|[-+ ])/u.exec(text)?.[0] ?? "";
      const rest = starts ? text.slice(line.sign.length) : text;
      if (rest !== "") line.parts.push({ ...part, text: rest });
    }
  }
  return lines;
}
