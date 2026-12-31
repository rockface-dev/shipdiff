// oxlint-disable effecttsgo/node-builtin-import -- a card is made in one step, so the files it speaks of are read synchronously, as clientPolicy does
import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import * as NodeFS from "node:fs";

import { fullPaths, MOST_PATHS } from "./approvalReach.ts";

/** Bytes read for one card at most. The server does nothing else meanwhile. */
const MOST_READ = 2_000_000;
/** Characters compared for one card at most. A search may compare all of them at every place. */
const MOST_COMPARED = 2_000_000_000;

type Compared = ProviderApprovalFileChange["disk"];

/** The files a path may lead to now: none when nothing is there, undefined when it cannot be told. */
function standing(path: string, cwd: string | null) {
  const meant = fullPaths(path, cwd);
  if (meant.length === 0) return undefined;
  const found: Array<{ readonly full: string; readonly stat: NodeFS.BigIntStats }> = [];
  for (const full of meant) {
    try {
      found.push({ full, stat: NodeFS.statSync(full, { bigint: true }) });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") return undefined;
    }
  }
  return found;
}

/** A file's text, when it has no more bytes than are left and no more than its size says. */
function textOf(full: string, left: { read: number }) {
  // Opening a pipe would wait for a writer without this.
  const file = NodeFS.openSync(full, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK);
  try {
    const stat = NodeFS.fstatSync(file);
    if (!stat.isFile() || stat.size > left.read) return undefined;
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let length = 0;
    for (let read = -1; read !== 0 && length < bytes.length; length += read) {
      read = NodeFS.readSync(file, bytes, length, bytes.length - length, null);
    }
    left.read -= length;
    return length > stat.size ? undefined : bytes.toString("utf8", 0, length);
  } finally {
    NodeFS.closeSync(file);
  }
}

export interface MovedFile {
  readonly from: string;
  readonly to: string;
  /** The agent named two files and not which of them is the old one. */
  readonly unordered?: boolean;
}

/** Whether a file with text in it lies where one of these goes. */
export function movesOverText(moves: ReadonlyArray<MovedFile>, cwd: string | null): boolean {
  return moves.slice(0, MOST_PATHS).some(({ from, to, unordered }) => {
    const sources = standing(from, cwd);
    // Nothing to move: it is done already. Without an order, one that is alone is the old one.
    if (unordered ? !sources?.length : sources?.length === 0) return false;
    return standing(to, cwd)?.some(
      ({ stat }) =>
        stat.isFile() &&
        stat.size > 0n &&
        // A new spelling of the same name, where upper and lower case are one.
        !sources?.some((source) => source.stat.ino === stat.ino && source.stat.dev === stat.dev),
    );
  });
}

export interface ProposedEdit {
  readonly path: string;
  readonly oldText: string;
  readonly newText: string;
}

/** Line ends and a byte order mark are no difference to a person. */
const lined = (text: string) => text.replace(/^\uFEFF/u, "").replaceAll("\r\n", "\n");
/** Nor is what is blank at the end. */
const plain = (text: string) => lined(text).trimEnd();

/** Where the passage stands, or -1. Undefined when the search could take too long. */
function placeIn(text: string, passage: string, left: { compared: number }) {
  if (passage.length > text.length) return -1;
  const cost = (text.length - passage.length + 1) * passage.length;
  // One that is not looked for takes nothing from the files after it.
  if (cost > left.compared) return undefined;
  left.compared -= cost;
  return text.indexOf(passage);
}

function comparedFile(
  edits: ReadonlyArray<ProposedEdit>,
  content: string,
  left: { compared: number },
): Compared {
  let text = lined(content);
  // The agent wrote it already, and asks afterwards.
  if (plain(edits.at(-1)?.newText ?? "") === text.trimEnd()) return undefined;
  let compared: Compared;
  for (const { oldText, newText } of edits) {
    const passage = plain(oldText);
    if (passage === text.trimEnd()) {
      text = lined(newText);
      continue;
    }
    // With its line breaks first, so that a line taken out is gone for the next edit.
    let before = lined(oldText);
    let at = placeIn(text, before, left);
    if (at === -1) {
      // Blank lines alone are nothing that a person would miss.
      if (passage === "") continue;
      if (passage !== before) at = placeIn(text, passage, left);
      before = passage;
    }
    if (at === undefined) return "unread";
    if (at === -1) return "differs";
    const [above, below] = [text.slice(0, at), text.slice(at + before.length)];
    // A passage is replaced where it stands. Most of a file, from its first line on or to its last
    // one, may also be meant as all of it.
    const whole = (above.trim() === "") !== (below.trim() === "");
    if (whole && passage.length * 2 > text.length) compared = "more";
    text = `${above}${lined(newText)}${below}`;
  }
  return compared;
}

/**
 * Whether the files hold what the agent says it replaces. Some agents write the whole new text and
 * some only their passage, and none says which, so a passage that stands there is taken for one.
 */
export function comparedWithDisk(edits: ReadonlyArray<ProposedEdit>, cwd: string | null): Compared {
  const files = new Map<string, ProposedEdit[]>();
  for (const edit of edits) {
    const ofFile = files.get(edit.path);
    if (ofFile) ofFile.push(edit);
    else files.set(edit.path, [edit]);
  }
  const left = { read: MOST_READ, compared: MOST_COMPARED };
  const said = new Set<Compared>();
  if (files.size > MOST_PATHS) said.add("unread");
  for (const [path, ofFile] of [...files].slice(0, MOST_PATHS)) {
    const found = standing(path, cwd);
    try {
      // None there is one without text. Of two that the name may mean, which one is not known.
      const [only, other] = found ?? [];
      const text = found === undefined || other ? undefined : only ? textOf(only.full, left) : "";
      said.add(
        text === undefined || text.includes("\0") ? "unread" : comparedFile(ofFile, text, left),
      );
    } catch {
      said.add("unread");
    }
  }
  return (["differs", "more", "unread"] as const).find((each) => said.has(each));
}
