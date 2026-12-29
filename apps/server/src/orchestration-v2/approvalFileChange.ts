import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderApprovalFileChange } from "@t3tools/contracts/providerPolicy";
import { diffArrays } from "diff";

/** Sent of a change at most: its beginning and its end. Each line is a row of its own on the card. */
const BEGINNING = { chars: 28_000, lines: 1_000 };
const END = { chars: 4_000, lines: 100 };

/**
 * The search for common lines runs on the event loop, so all edits of one approval share this
 * allowance. An edit past it shows all its old lines, then all its new ones.
 */
const COMPARED = { chars: 200_000, changedLines: 1_000 };

const textOf = (value: unknown) => (typeof value === "string" ? value : undefined);
const signed = (sign: string, lines: ReadonlyArray<string>) => lines.map((line) => sign + line);
const linesOf = (text: string) => (text === "" ? [] : text.split("\n"));

/** What the lines alone do not say, in the tool's own words. No line of a file starts like it. */
const heading = (...words: ReadonlyArray<string | false | undefined>) => {
  const said = words.filter(Boolean).join(" ").replace(/\s+/gu, " ");
  return said === "" ? [] : [`@@ ${said} @@`];
};

function replacedLines(before: string, after: string, left: typeof COMPARED) {
  const [old, next] = [linesOf(before), linesOf(after)];
  const chars = before.length + after.length;
  if (chars <= left.chars) {
    const parts = diffArrays(old, next, { maxEditLength: left.changedLines });
    left.chars -= chars;
    left.changedLines -=
      parts?.reduce((sum, part) => sum + (part.added || part.removed ? part.count : 0), 0) ??
      left.changedLines;
    if (parts !== undefined) {
      return parts.flatMap((part) =>
        signed(part.removed ? "-" : part.added ? "+" : " ", part.value),
      );
    }
  }
  return [...signed("-", old), ...signed("+", next)];
}

function editedLines(edits: ReadonlyArray<unknown>): ReadonlyArray<string> | undefined {
  const left = { ...COMPARED };
  const lines: string[] = [];
  for (const [index, edit] of edits.entries()) {
    const fields = (edit ?? {}) as Record<string, unknown>;
    const [before, after] = [textOf(fields.old_string), textOf(fields.new_string)];
    // Part of a change would read as all of it.
    if (before === undefined || after === undefined) return undefined;
    const place = edits.length > 1 && `${index + 1}/${edits.length}`;
    for (const line of heading(place, fields.replace_all === true && "replace_all")) {
      lines.push(line);
    }
    for (const line of replacedLines(before, after, left)) lines.push(line);
  }
  return lines;
}

/** By the tool's name: a field the tool does not read must not decide what the card says. */
function changedLines(
  tool: string,
  input: Record<string, unknown>,
): ReadonlyArray<string> | undefined {
  switch (tool) {
    case "write": {
      const content = textOf(input.content);
      return content === undefined
        ? undefined
        : [...heading("write"), ...signed("+", content.split("\n"))];
    }
    case "notebookedit": {
      const source = textOf(input.new_source);
      if (source === undefined) return undefined;
      const mode = textOf(input.edit_mode) ?? "replace";
      const type = textOf(input.cell_type);
      return [
        ...heading(textOf(input.cell_id), mode, type !== undefined && `cell_type=${type}`),
        ...(mode === "delete" ? [] : signed("+", source.split("\n"))),
      ];
    }
    case "edit":
      return editedLines([input]);
    case "multiedit":
      return Array.isArray(input.edits) ? editedLines(input.edits) : undefined;
    default:
      return undefined;
  }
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
  // Inside a line, the end first says which kind of line it goes on with.
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const goesOn = lineStart === start ? "" : `${text.charAt(lineStart)}…`;
  return {
    text: text.slice(0, stop),
    cut: { hidden: start - stop, end: goesOn + text.slice(start) },
  };
}

/** What Claude's file tools would write, read from the input the user is asked to approve. */
export function claudeApprovalFileChange(
  tool: string,
  toolInput: Record<string, unknown>,
): { readonly fileChange?: ProviderApprovalFileChange } {
  const lines = changedLines(tool, toolInput);
  return lines === undefined || lines.length === 0 ? {} : { fileChange: bounded(lines.join("\n")) };
}

/** Once an approval is settled, however that came, its change is not kept: the tool call has it. */
export function approvalItemForStorage(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  return isOrchestrationV2WorkActive(item.status) ? item : withoutApprovalFileChange(item);
}

/** Also for guests, who see no file contents. */
export function withoutApprovalFileChange(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "approval_request" || item.fileChange === undefined) return item;
  const { fileChange: _fileChange, ...shown } = item;
  return shown;
}
