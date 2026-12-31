import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import {
  approvalFileChange,
  approvalOnDisk,
  COMPARED,
  comparedLines,
  heading,
  linesOf,
  signed,
} from "@t3tools/provider-acp/server/approvalFileChange";
import {
  reachOf,
  type ThreadFolders,
  type TouchedPath,
} from "@t3tools/provider-acp/server/approvalReach";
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

const CLAUDE_FILE_TOOLS = new Set(["write", "edit", "multiedit", "notebookedit"]);
const NO_FOLDERS: ThreadFolders = { cwd: null };

/** What Claude's file tools would write, read from the input the user is asked to approve. */
export function claudeApprovalFileChange(
  tool: string,
  toolInput: Record<string, unknown>,
  folders: ThreadFolders = NO_FOLDERS,
): { readonly fileChange?: ProviderApprovalFileChange } {
  const paths = CLAUDE_FILE_TOOLS.has(tool) ? [toolInput.file_path, toolInput.notebook_path] : [];
  return approvalOnDisk(
    approvalFileChange(() => changedLines(tool, toolInput)),
    () => ({ touched: paths.flatMap((path) => (typeof path === "string" ? [{ path }] : [])) }),
    folders,
  );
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

interface CodexChange {
  readonly path: string;
  readonly kind: { readonly type: string; readonly move_path?: string | null };
}

/** The files a change of Codex touches, and the folder it wants to write to besides. */
function codexTouched(
  changes: ReadonlyArray<CodexChange>,
  grantRoot: string | null | undefined,
): ReadonlyArray<TouchedPath> {
  const files = changes.flatMap(({ path, kind }) =>
    kind.move_path
      ? [{ path, removed: true }, { path: kind.move_path }]
      : [{ path, removed: kind.type === "delete" }],
  );
  return grantRoot?.trim() ? [...files, { path: grantRoot }] : files;
}

/** What Codex would write: the changes of the item an approval names, as they were proposed. */
export function codexApprovalFileChange(
  changes: ReadonlyArray<CodexSchema.V2FileUpdateChange> = [],
  folders: ThreadFolders = NO_FOLDERS,
  grantRoot?: string | null,
): { readonly fileChange?: ProviderApprovalFileChange } {
  return approvalOnDisk(
    approvalFileChange(() => (changes.length === 0 ? undefined : codexLines(changes))),
    // Codex compares an edit with the file itself, when it writes.
    () => ({
      touched: codexTouched(changes, grantRoot),
      moves: changes.flatMap(({ path: from, kind }) =>
        kind.type === "update" && kind.move_path ? [{ from, to: kind.move_path }] : [],
      ),
    }),
    folders,
  );
}

/** The place a grant begins at. The project's own folder and unnamed ones have none to look up. */
function codexGrantedFolder(path: CodexSchema.V2FileSystemPath): ReadonlyArray<string> {
  if (path.type === "path") return [path.path];
  if (path.type === "glob_pattern") return [path.pattern.replace(/[^\\/]*[*?[{].*$/su, "") || "."];
  if (path.value.kind === "root") return ["/"];
  return path.value.kind === "slash_tmp" ? ["/tmp"] : [];
}

/**
 * Whether an earlier "Always allow this session" may answer for this change: only when every file
 * is known to lie in the thread's folders. Codex keeps such an answer for the same files alone;
 * that it reaches others is this app's doing. So answer for one change: Codex then asks each time.
 */
export function codexStaysInside(
  changes: ReadonlyArray<CodexChange> | undefined,
  grantRoot: string | null | undefined,
  folders: ThreadFolders,
): boolean {
  // Codex may announce an item before it knows its files.
  if (changes === undefined || changes.length === 0) return false;
  return reachOf(codexTouched(changes, grantRoot), folders).inside;
}

/** The folders Codex asks to write to. */
export function codexAccessFileChange(
  { fileSystem }: CodexSchema.PermissionsRequestApprovalParams["permissions"],
  folders: ThreadFolders,
): { readonly fileChange?: ProviderApprovalFileChange } {
  const entries = (fileSystem?.entries ?? []).flatMap(({ access, path }) =>
    access === "write" ? codexGrantedFolder(path) : [],
  );
  const touched = [...(fileSystem?.write ?? []), ...entries].map((path) => ({ path }));
  return approvalOnDisk({}, () => ({ touched }), folders);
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
