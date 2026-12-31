import { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import { diffArrays } from "diff";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/compat";

import {
  comparedWithDisk,
  type MovedFile,
  movesOverText,
  type ProposedEdit,
} from "./approvalLosses.ts";
import {
  namedBy,
  namedIn,
  reachOf,
  type ThreadFolders,
  type TouchedPath,
} from "./approvalReach.ts";
import { ACP_RAW_INPUT_PATH_KEYS, unknownRecord } from "./clientPolicy.ts";
import {
  type AcpPermissionRequest,
  type AcpToolCallState,
  extractPermissionFilePaths,
  TOOL_CALL_CONTENT_TRUNCATION_MARKER,
} from "./runtimeModel.ts";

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
  const writes = /\n@@ (?:\d+\/\d+ )?write /u.test(hidden);
  return {
    text: text.slice(0, stop),
    cut: {
      hidden: hidden.length,
      end: above + goesOn + text.slice(start),
      ...(writes ? { writes } : {}),
    },
  };
}

const isFileChange = Schema.is(ProviderApprovalFileChange);

/** Two paths as long as systems allow. A heading is never cut, so a longer one is not shown. */
const LONGEST_HEADING = 10_000;

const TOO_LONG = { fileChange: { text: "", note: "too-long" } } as const;

/**
 * The change as an approval carries it. It must never cost the approval itself: when its lines
 * cannot be made, or the item could not be stored with it, the approval goes without it. No lines
 * at all mean that the names say everything.
 */
export function approvalFileChange(
  make: () => ReadonlyArray<string> | "too-long" | undefined,
  note?: "earlier",
): { readonly fileChange?: ProviderApprovalFileChange } {
  try {
    const lines = make();
    if (lines === undefined) return {};
    if (lines === "too-long") return TOO_LONG;
    if (lines.some((line) => line.startsWith("@@") && line.length >= LONGEST_HEADING)) {
      return TOO_LONG;
    }
    const fileChange = {
      ...(lines.length === 0 ? { text: "" } : bounded(lines.join("\n"))),
      ...(note === undefined ? {} : { note }),
    };
    return isFileChange(fileChange) ? { fileChange } : {};
  } catch {
    return {};
  }
}

const MOST_NAMED = 3;

/** The real places of those files that lie outside the thread's folders. */
function saidOutside(touched: ReadonlyArray<TouchedPath>, folders: ThreadFolders) {
  const { outside } = reachOf(touched, folders);
  if (outside.length === 0) return {};
  const named = outside.slice(0, MOST_NAMED).map(nameOnOneLine);
  const others = outside.length - named.length;
  return { outside: others === 0 ? named : [...named, `… +${others}`] };
}

/**
 * The approval with what only the disk tells. A path alone does not say where it leads: it may go
 * through a link, or up and out. This must never cost the approval either.
 */
export function approvalOnDisk(
  approval: ReturnType<typeof approvalFileChange>,
  asked: () => {
    readonly touched: ReadonlyArray<TouchedPath>;
    readonly moves?: ReadonlyArray<MovedFile>;
    /** "unread" when a text it replaces is not known whole. */
    readonly edits?: ReadonlyArray<ProposedEdit> | "unread";
  },
  folders: ThreadFolders,
): ReturnType<typeof approvalFileChange> {
  try {
    const { touched, moves = [], edits = [] } = asked();
    const disk = edits === "unread" ? edits : comparedWithDisk(edits, folders.cwd);
    const said = {
      ...saidOutside(touched, folders),
      ...(movesOverText(moves, folders.cwd) ? { replaces: true } : {}),
      ...(disk === undefined ? {} : { disk }),
    };
    if (Object.keys(said).length === 0) return approval;
    return { fileChange: { ...(approval.fileChange ?? { text: "", note: "unshown" }), ...said } };
  } catch {
    return approval;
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

type ToolCallContent = EffectAcpSchema.ToolCallUpdate["content"];
const changesIn = (content: ToolCallContent) =>
  (content ?? []).filter((entry) => entry.type !== "content");

/**
 * What an ACP agent would write, read from the diffs in its permission request itself. Nothing
 * when they may be only a part of it: a patch, which ACP lets cover "some" of the changes, or a
 * file without a diff among those policy reads from `named`, the call as all its updates told it.
 */
function acpLines(
  content: ToolCallContent,
  named: Pick<EffectAcpSchema.ToolCallUpdate, "locations" | "rawInput">,
  cwd: string | null,
): ReadonlyArray<string> | "too-long" | undefined {
  const entries = changesIn(content);
  if (entries.length === 0) return undefined;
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
        : comparedLines(oldText, newText, left);
    // All old lines and then all new ones would hide what differs.
    if (changed === undefined) return "too-long";
    shown.add(pathKey(path, cwd));
    const place = entries.length > 1 && `${index + 1}/${entries.length}`;
    for (const line of heading(place, writes && "write", path)) lines.push(line);
    for (const line of writes ? changed : linesNearChanges(changed)) lines.push(line);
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

/** The input of fx's `write_file`, which is the request itself. Another field might mean more. */
function fxWrite({ name, rawInput }: EffectAcpSchema.ToolCallUpdate): ToolCallContent {
  const input = unknownRecord(rawInput);
  if (name !== "write_file" || input === undefined) return undefined;
  const { path, content: newText, ...others } = input;
  if (typeof path !== "string" || typeof newText !== "string") return undefined;
  return Object.keys(others).length > 0 ? undefined : [{ type: "diff", path, newText }];
}

/** Whether this server kept only the end of a text when it stored the entry, as for some agents. */
function cutWhenStored(entry: NonNullable<ToolCallContent>[number]) {
  if (entry.type !== "diff") return false;
  const { oldText, newText } = entry as Record<string, unknown>;
  return [oldText, newText].some(
    (text) => typeof text === "string" && text.startsWith(TOOL_CALL_CONTENT_TRUNCATION_MARKER),
  );
}

/** Whether it left out what it could not keep whole, or not find in the file. */
const omittedWhenStored = (entry: NonNullable<ToolCallContent>[number]) =>
  unknownRecord((entry as Record<string, unknown>).patch)?.format === "omitted";

/** The files Kiro asks about at the end of a turn, each with the call that sent its change. */
function kiroReview(request: EffectAcpSchema.RequestPermissionRequest) {
  const kiro = unknownRecord(unknownRecord(request._meta)?.kiro);
  if (kiro?.type !== "turn_approval" || !Array.isArray(kiro.files)) return undefined;
  return kiro.files.map((file) => ({
    path: typeof file === "string" ? file : String(unknownRecord(file)?.path ?? ""),
    toolCallId: String(unknownRecord(file)?.toolCallId ?? ""),
  }));
}

interface AcpRequest extends ThreadFolders {
  readonly driver: string;
  /** As it came, without what earlier updates said of the call. */
  readonly request: EffectAcpSchema.RequestPermissionRequest;
  /** The call as policy reads it, with every path that any of its updates named. */
  readonly named: EffectAcpSchema.ToolCallUpdate;
  /** The calls of the session that asks. */
  readonly tools: ReadonlyMap<string, AcpToolCallState>;
  /** Whether an update of a call could not be read. */
  readonly unread: (toolCallId: string) => boolean;
}

/** A field no schema vouches for, when it holds a path. */
const touchedAt = (path: unknown, removed = false): ReadonlyArray<TouchedPath> =>
  typeof path === "string" ? [{ path, removed }] : [];

/** The paths that the request and the updates before it name. Policy may know them as one unknown. */
function acpLocations({ request: { toolCall }, tools }: AcpRequest) {
  const paths = [
    ...namedIn({ locations: toolCall.locations }),
    ...namedBy(tools.get(toolCall.toolCallId)),
  ];
  return [...new Set(paths)].map((path) => ({ path }));
}

/** Every file an ACP request names, in its fields or in its change. */
function acpTouched(input: AcpRequest): ReadonlyArray<TouchedPath> {
  const { request, named } = input;
  const { oldPath, newPath } = unknownRecord(named.rawInput) ?? {};
  const from = named.kind === "move" && newPath !== oldPath ? oldPath : undefined;
  const consent = unknownRecord(unknownRecord(unknownRecord(request._meta)?.kiro)?.consent);
  const deletes = named.kind === "delete";
  const changes = changesIn(named.content).flatMap((entry) => {
    if (entry.type !== "diff") return [];
    // A call that says "delete" and brings a text writes it.
    if (!("changes" in entry)) {
      return touchedAt(entry.path, deletes && entry.newText === "");
    }
    return (entry.changes ?? []).flatMap((change) => [
      ...touchedAt(change.path, change.operation === "delete"),
      ...(change.operation === "move" ? touchedAt(change.oldPath, true) : []),
    ]);
  });
  return [
    ...(kiroReview(request) ?? []).map(({ path }) => ({ path })),
    ...(consent?.capability === "fs_write" ? [{ path: String(consent.resource ?? "") }] : []),
    // Without its kind and its diffs, no two names come back as one "old -> new".
    ...extractPermissionFilePaths({
      ...named,
      kind: null,
      content: null,
      locations: acpLocations(input),
    }).map((path) => ({
      path,
      removed: deletes || path === from,
    })),
    ...changes,
  ];
}

/** The files an ACP request gives another name, as far as it says so. */
function acpMoves(input: AcpRequest): ReadonlyArray<MovedFile> {
  const { named } = input;
  const moves = changesIn(named.content).flatMap((entry) =>
    entry.type === "diff" && "changes" in entry
      ? (entry.changes ?? []).flatMap((change) => {
          if (change.operation !== "move") return [];
          const { oldPath, path } = change;
          return typeof oldPath === "string" && typeof path === "string"
            ? [{ from: oldPath, to: path }]
            : [];
        })
      : [],
  );
  if (named.kind !== "move" || moves.length > 0) return moves;
  const { oldPath: from, newPath: to } = unknownRecord(named.rawInput) ?? {};
  if (typeof from === "string" && typeof to === "string") return [{ from, to }];
  const [first, second, ...others] = acpLocations(input).map(({ path }) => path);
  return first !== undefined && second !== undefined && others.length === 0
    ? [{ from: first, to: second, unordered: true }]
    : [];
}

/** The texts an ACP agent says it replaces, from its request or else from what it sent before. */
function acpEdits({
  request,
  named,
  tools,
  unread,
}: AcpRequest): ReadonlyArray<ProposedEdit> | "unread" {
  const own = changesIn(request.toolCall.content);
  const calls = kiroReview(request) ?? [request.toolCall];
  const sent = [...new Set(calls.map(({ toolCallId }) => toolCallId))].flatMap((id) => {
    const content = unread(id) ? undefined : tools.get(id)?.data.content;
    return Array.isArray(content) ? changesIn(content as ToolCallContent) : [];
  });
  // Without an old text the card says already that the file is written whole.
  const edits = (own.length > 0 ? own : sent).flatMap((entry) =>
    entry.type === "diff" && !("changes" in entry) && entry.oldText
      ? [{ ...entry, oldText: entry.oldText }]
      : [],
  );
  // The old text of a file that also gets a new name may lie under either.
  const unsure = named.kind === "move" ? edits.length > 0 : edits.some(cutWhenStored);
  return unsure ? "unread" : edits;
}

/**
 * The change an ACP agent asks about: the one in its request, else the one it sent before for the
 * same call, which the card then says.
 */
export const acpRequestFileChange = (input: AcpRequest) =>
  approvalOnDisk(
    requestedChange(input),
    () => ({ touched: acpTouched(input), moves: acpMoves(input), edits: acpEdits(input) }),
    input,
  );

function requestedChange(input: AcpRequest): ReturnType<typeof approvalFileChange> {
  const { request, named, tools, cwd } = input;
  const own = (input.driver === "fx" && fxWrite(request.toolCall)) || request.toolCall.content;
  if (changesIn(own).length > 0) return acpApprovalFileChange(own, named, cwd);

  const review = kiroReview(request);
  const sent: Array<ReturnType<typeof changesIn>[number]> = [];
  const locations: Array<{ readonly path: string }> = [...(review ?? [])];
  for (const id of new Set(
    review?.map((file) => file.toolCallId) ?? [request.toolCall.toolCallId],
  )) {
    const data = input.unread(id) ? undefined : tools.get(id)?.data;
    const changes = Array.isArray(data?.content) ? changesIn(data.content as ToolCallContent) : [];
    // Another call may show the same file, and this one's part of it would be missed.
    if (changes.length === 0) return {};
    sent.push(...changes);
    if (Array.isArray(data?.locations)) {
      locations.push(...(data.locations as ReadonlyArray<EffectAcpSchema.ToolCallLocation>));
    }
  }
  const paths = review === undefined ? named : { locations };
  return approvalFileChange(() => {
    if (sent.some(cutWhenStored)) return "too-long";
    return sent.some(omittedWhenStored) ? undefined : acpLines(sent, paths, cwd);
  }, "earlier");
}

/** The box of a card shows about this much of one name, and the end of a path says the most. */
const LONGEST_NAME = 200;

const withEndInSight = (name: string) =>
  name.length <= LONGEST_NAME
    ? name
    : `${name.slice(0, 90).replace(/[\uD800-\uDBFF]$/u, "")} … ${name.slice(-100).replace(/^[\uDC00-\uDFFF]/u, "")}`;

/** A line break in a file's name would pass for the end of it. `name` may be "old -> new". */
export const nameOnOneLine = (name: string) =>
  name.replaceAll("\n", "⏎").split(" -> ").map(withEndInSight).join(" -> ");

/** A name alone on its line. `+page.svelte` would look like an added line, `./+page.svelte` not. */
const nameAlone = (name: string) => (/^(?:@@|[-+ ])/u.test(name) ? `./${name}` : name);

/** What the card names. An edit names its files alone; a deletion must not look like one. */
export function acpApprovalPrompt(
  parsed: AcpPermissionRequest,
  toolCall: EffectAcpSchema.ToolCallUpdate,
): string | undefined {
  if (parsed.kind !== "edit" && parsed.kind !== "delete" && parsed.kind !== "move") {
    return parsed.detail;
  }
  const names = extractPermissionFilePaths(toolCall);
  // Otherwise the detail is the agent's title or a command.
  if (names.length === 0 || parsed.detail !== names.join("\n")) return parsed.detail;
  return names
    .map(nameOnOneLine)
    .map((name) => (parsed.kind === "edit" ? nameAlone(name) : `${parsed.kind} ${name}`))
    .join("\n");
}
