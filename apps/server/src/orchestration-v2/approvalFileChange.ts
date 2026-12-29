import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import {
  approvalFileChange,
  COMPARED,
  comparedLines,
  heading,
  linesOf,
  signed,
} from "@t3tools/provider-acp/server/approvalFileChange";
import type * as CodexSchema from "effect-codex-app-server/schema";

const textOf = (value: unknown) => (typeof value === "string" ? value : undefined);

/** An edit past the allowance shows all its old lines, then all its new ones. */
function replacedLines(before: string, after: string, left: typeof COMPARED) {
  return (
    comparedLines(before, after, left) ?? [
      ...signed("-", linesOf(before)),
      ...signed("+", linesOf(after)),
    ]
  );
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

/** What Claude's file tools would write, read from the input the user is asked to approve. */
export function claudeApprovalFileChange(
  tool: string,
  toolInput: Record<string, unknown>,
): { readonly fileChange?: ProviderApprovalFileChange } {
  return approvalFileChange(() => changedLines(tool, toolInput));
}

/**
 * Codex sends an update as hunks, and names the new path of a moved file once more below them. No
 * lines when it only moves the file.
 */
function codexUpdateLines(diff: string, movePath: string | undefined) {
  // Codex may count it as the end of a line, so an added line could pass for the rest of another.
  if (/\r(?!\n)/u.test(diff)) return undefined;
  const moved = `\n\nMoved to: ${movePath}`;
  const hunks = (movePath && diff.endsWith(moved) ? diff.slice(0, -moved.length) : diff)
    .replace(/^--- .*\n\+\+\+ .*\n(?=@@)/u, "")
    .replace(/\n$/u, "");
  const lines = linesOf(hunks);
  const known =
    (hunks === "" ? movePath !== undefined : hunks.startsWith("@@")) &&
    lines.every((line) => /^(?:@@|[-+ \\])/u.test(line));
  return known ? lines : undefined;
}

function codexLines(
  changes: ReadonlyArray<CodexSchema.V2FileUpdateChange>,
): ReadonlyArray<string> | undefined {
  const lines: string[] = [];
  for (const [index, { path, kind, diff }] of changes.entries()) {
    const movePath = kind.type === "update" ? (kind.move_path ?? undefined) : undefined;
    const changed =
      kind.type === "update"
        ? codexUpdateLines(diff, movePath)
        : signed(kind.type === "add" ? "+" : "-", linesOf(diff));
    if (changed === undefined) return undefined;
    // An added file may replace one that exists. The card names a single file itself.
    const word = kind.type === "add" ? "write" : kind.type;
    const said =
      changes.length > 1
        ? [`${index + 1}/${changes.length}`, word, path, movePath && `-> ${movePath}`]
        : [word === "write" && word];
    for (const line of heading(...said)) lines.push(line);
    for (const line of changed) lines.push(line);
  }
  return lines;
}

/** What Codex would write: the changes of the item an approval names, as they were proposed. */
export function codexApprovalFileChange(
  changes: ReadonlyArray<CodexSchema.V2FileUpdateChange> = [],
): { readonly fileChange?: ProviderApprovalFileChange } {
  return approvalFileChange(() => (changes.length === 0 ? undefined : codexLines(changes)));
}

/** Keeps what Codex made of a change it has announced, for an approval it asks for after this. */
export function codexPatchUpdated(
  turn:
    | {
        readonly runningFileChangeItems: Map<
          string,
          Extract<CodexSchema.V2ThreadItem, { type: "fileChange" }>
        >;
        readonly fileChangeKindsByItem: Map<
          string,
          Readonly<Record<string, CodexSchema.V2PatchChangeKind>>
        >;
      }
    | undefined,
  { itemId, changes }: CodexSchema.V2FileChangePatchUpdatedNotification,
) {
  const started = turn?.runningFileChangeItems.get(itemId);
  // `item/started` brings the whole change, so nothing before it counts.
  if (turn === undefined || started === undefined) return;
  turn.runningFileChangeItems.set(itemId, { ...started, changes });
  turn.fileChangeKindsByItem.set(
    itemId,
    Object.fromEntries(changes.map(({ path, kind }) => [path, kind])),
  );
}

/**
 * Once an approval is settled, however that came, its change is not kept: the tool call has it.
 * While it waits, one whose agent gave this server no change to show says so, for every agent.
 */
export function approvalItemForStorage(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "approval_request") return item;
  if (!isOrchestrationV2WorkActive(item.status)) return withoutApprovalFileChange(item);
  if (item.requestKind !== "file-change" || item.fileChange !== undefined) return item;
  return { ...item, fileChange: { text: "", note: "unshown" } };
}

/** The same for a write that goes to the log without `normalizeEvents`. */
export function approvalEventForStorage(
  event: OrchestrationV2DomainEvent,
): OrchestrationV2DomainEvent {
  if (event.type !== "turn-item.updated") return event;
  const payload = approvalItemForStorage(event.payload);
  return payload === event.payload ? event : { ...event, payload };
}

/** Also for guests, who see no file contents. */
export function withoutApprovalFileChange(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "approval_request" || item.fileChange === undefined) return item;
  const { fileChange: _fileChange, ...shown } = item;
  return shown;
}
