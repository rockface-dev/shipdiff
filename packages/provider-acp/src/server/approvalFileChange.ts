import { ProviderApprovalFileChange } from "@t3tools/contracts/providerPolicy";
import { diffArrays } from "diff";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/compat";

import { ACP_RAW_INPUT_PATH_KEYS, unknownRecord } from "./clientPolicy.ts";

/** Sent of a change at most: its beginning and its end. Each line is a row of its own on the card. */
const BEGINNING = { chars: 28_000, lines: 1_000 };
const END = { chars: 4_000, lines: 100 };

/**
 * The search for common lines runs on the event loop, so all edits of one approval share this
 * allowance.
 */
export const COMPARED = { chars: 200_000, changedLines: 1_000 };

export const signed = (sign: string, lines: ReadonlyArray<string>) =>
  lines.map((line) => sign + line);
export const linesOf = (text: string) => (text === "" ? [] : text.split("\n"));

/** What the lines alone do not say, in the tool's own words. No line of a file starts like it. */
export const heading = (...words: ReadonlyArray<string | false | undefined>) => {
  const said = words.filter(Boolean).join(" ").replace(/\s+/gu, " ");
  return said === "" ? [] : [`@@ ${said} @@`];
};

/** The lines of both texts, or nothing when the search for the common ones passes the allowance. */
export function comparedLines(before: string, after: string, left: typeof COMPARED) {
  const chars = before.length + after.length;
  if (chars > left.chars) return undefined;
  const parts = diffArrays(linesOf(before), linesOf(after), { maxEditLength: left.changedLines });
  left.chars -= chars;
  left.changedLines -=
    parts?.reduce((sum, part) => sum + (part.added || part.removed ? part.count : 0), 0) ??
    left.changedLines;
  return parts?.flatMap((part) => signed(part.removed ? "-" : part.added ? "+" : " ", part.value));
}

/** The line `at` lies in, its end included, when that is a heading. */
function headingAt(text: string, at: number) {
  const from = text.lastIndexOf("\n", at - 1) + 1;
  if (!text.startsWith("@@", from)) return undefined;
  const to = text.indexOf("\n", from);
  return { from, to: to === -1 ? text.length : to };
}

function bounded(text: string): ProviderApprovalFileChange {
  let stop = 0;
  for (let line = 0; line < BEGINNING.lines && stop !== -1; line += 1) {
    stop = text.indexOf("\n", stop + 1);
  }
  stop = Math.min(stop === -1 ? text.length : stop, BEGINNING.chars);
  let start = text.length;
  for (let line = 0; line < END.lines && start > 0; line += 1) {
    start = text.lastIndexOf("\n", start - 1);
  }
  start = Math.max(start + 1, text.length - END.chars);
  if (stop >= start) return { text };

  // Neither cut may fall inside a code point.
  if (/[\uD800-\uDBFF]/u.test(text.charAt(stop - 1))) stop -= 1;
  if (/[\uDC00-\uDFFF]/u.test(text.charAt(start))) start += 1;
  // Nor inside a heading, nor right below one. Both are final from here on, and only whole
  // headings lie between them.
  stop = headingAt(text, stop)?.to ?? stop;
  start = headingAt(text, start - 1)?.from ?? start;
  if (stop >= start) return { text };

  // Inside a line, the end first says which kind of line it goes on with.
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const goesOn = lineStart === start ? "" : `${text.charAt(lineStart)}…`;
  // The end names the file or edit it belongs to, when that heading was left out. Only one with
  // a place (`2/3`) names one, unlike the hunks of an update.
  const named = goesOn === "" && /^@@ \d+\/\d+ /u.test(text.slice(start, start + 40));
  const hidden = text.slice(stop, start);
  const last = named ? undefined : [...hidden.matchAll(/\n(@@ \d+\/\d+ [^\n]*)/gu)].at(-1)?.[1];
  const above = last === undefined ? "" : `${last}\n${heading("…")[0]}\n`;
  return {
    text: text.slice(0, stop),
    cut: { hidden: hidden.length, end: above + goesOn + text.slice(start) },
  };
}

const isFileChange = Schema.is(ProviderApprovalFileChange);

/** Two paths as long as systems allow. A heading is never cut, so a longer one is not shown. */
const LONGEST_HEADING = 10_000;

/**
 * The change as an approval carries it. It must never cost the approval itself: when its lines
 * cannot be made, or the item could not be stored with it, the approval goes without it.
 */
export function approvalFileChange(make: () => ReadonlyArray<string> | undefined): {
  readonly fileChange?: ProviderApprovalFileChange;
} {
  try {
    const lines = make() ?? [];
    const readable = lines.every((line) => !line.startsWith("@@") || line.length < LONGEST_HEADING);
    if (lines.length === 0 || !readable) return {};
    const fileChange = bounded(lines.join("\n"));
    return isFileChange(fileChange) ? { fileChange } : {};
  } catch {
    return {};
  }
}

const CONTEXT_LINES = 3;

/** An agent may send whole files. Only the lines around a change stay, so no cut can hide it. */
function linesNearChanges(lines: ReadonlyArray<string>): ReadonlyArray<string> {
  const near = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (line.startsWith(" ")) continue;
    for (let at = index - CONTEXT_LINES; at <= index + CONTEXT_LINES; at += 1) near.add(at);
  }
  return lines.flatMap((line, index) => {
    if (near.has(index)) return [line];
    // One mark for all lines left out in a row; what follows a last line break is no line.
    const first = index === 0 || near.has(index - 1);
    return first && !(line === " " && index === lines.length - 1) ? heading("…") : [];
  });
}

/** As one string, when that is certain: an escape or a leading `~` may mean another file. */
const pathKey = (path: string, cwd: string | null) => {
  const plain = path.replace(/^file:\/\/(?=\/[^%?#]*$)/u, "");
  const relative = plain !== "" && !/^(?:[\\/~]|[a-z][\w+.-]*:)/iu.test(plain);
  return relative && cwd !== null ? `${cwd.replace(/\/$/u, "")}/${plain}` : plain;
};

/**
 * What an ACP agent would write, read from the diffs in its permission request itself. Nothing
 * when they may be only a part of it: a patch, which ACP lets cover "some" of the changes, or a
 * file without a diff among those policy reads from `named`, the call as all its updates told it.
 */
function acpLines(
  content: EffectAcpSchema.ToolCallUpdate["content"],
  named: Pick<EffectAcpSchema.ToolCallUpdate, "locations" | "rawInput">,
  cwd: string | null,
): ReadonlyArray<string> | undefined {
  const entries = (content ?? []).filter((entry) => entry.type !== "content");
  const left = { ...COMPARED };
  const shown = new Set<unknown>();
  const lines: string[] = [];
  for (const [index, entry] of entries.entries()) {
    if (entry.type !== "diff" || "changes" in entry) return undefined;
    const { path, oldText, newText } = entry;
    if (path.trim() === "" || oldText === newText) return undefined;
    // Agents also send no old text, or an empty one, for a file that exists: then all of it goes.
    const writes = !oldText;
    const changed = writes
      ? signed("+", linesOf(newText))
      : newText === ""
        ? signed("-", linesOf(oldText))
        : linesNearChanges(comparedLines(oldText, newText, left) ?? []);
    if (!writes && changed.length === 0) return undefined;
    shown.add(pathKey(path, cwd));
    const place = entries.length > 1 && `${index + 1}/${entries.length}`;
    for (const line of heading(place, writes && "write", path)) lines.push(line);
    for (const line of changed) lines.push(line);
  }
  const input = unknownRecord(named.rawInput);
  const paths = [
    ...(named.locations ?? []).map((location) => location.path),
    ...ACP_RAW_INPUT_PATH_KEYS.flatMap((key) => (input?.[key] == null ? [] : [input[key]])),
  ];
  const all = paths.every((path) => typeof path === "string" && shown.has(pathKey(path, cwd)));
  return all ? lines : undefined;
}

export const acpApprovalFileChange = (...request: Parameters<typeof acpLines>) =>
  approvalFileChange(() => acpLines(...request));
