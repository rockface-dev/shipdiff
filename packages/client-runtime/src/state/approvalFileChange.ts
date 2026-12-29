import type { ProviderApprovalFileChange } from "@t3tools/contracts/providerPolicy";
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

/**
 * What an approval card shows: the request, then the change it asks for. A change the server cut
 * reads like a text the card itself cut: its beginning, how much is left out, and its end.
 */
export function approvalCardParts(
  detail: string,
  change: ProviderApprovalFileChange | undefined,
): ApprovalTextScan {
  if (change === undefined) return approvalTextParts(detail);
  // A line break in a file's name must not begin a line that passes for one of the change.
  const text = `${detail.replaceAll("\n", "⏎")}\n${change.text}`;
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
