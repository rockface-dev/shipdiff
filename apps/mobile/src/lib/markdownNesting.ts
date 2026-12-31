import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import type { MarkdownNode } from "./markdownDocument";

// As many quotes and lists inside each other as our own reader of Markdown opens
// (`maxContainers` in patches/micromark@4.0.2.patch).
const MAX_CONTAINERS = 100;
const CONTAINERS = new Set(["blockquote", "listItem", "footnoteDefinition"]);
// What may go on over several lines in which a reader without a limit would find a further quote or list.
const TEXT_BLOCKS = new Set(["paragraph", "heading", "table", "definition"]);
const MARKER = String.raw`(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))`;
// The innermost of a hundred has all others before it on its line, as a marker or as its indent,
// where a tab stands for two lists at most.
const MAY_BE_TOO_DEEP = new RegExp(
  String.raw`^(?=[ \t]*${MARKER})[ \t>*+\-.)\d]{${MAX_CONTAINERS / 2},}`,
  "m",
);
// Up to where the backslash goes: before the sign, which in a numbered marker follows the number.
const TO_SIGN = /(?=>|[-+*](?:\s|$))|\d{1,9}(?=[.)](?:\s|$))/y;
const LINE_END = /\r\n?|\n/g;
// Emphasis, strong and strikethrough inside each other, of which as many are kept.
const MARKS = new Set(["emphasis", "strong", "delete"]);
const MAX_MARKS = 100;
// Past what our own reader pairs in one paragraph (`maxPairs`, and `maxLabels` for pictures, in
// patches/micromark-core-commonmark@2.0.3.patch) signs stay text, which one without a limit pairs.
const MAX_LOOSE_SIGNS = 200;
const PROSE = new Set(["paragraph", "heading", "tableCell"]);
// Words between two equal runs of signs, with nothing that could keep the two apart, hold nothing deeper.
const PAIR = String.raw`(?<![^ \t\r\n])(\*{1,3}|_{1,3}|~~?)(?!\s)(?:(?!\/\/|www\.)[^*_~\x60[\]<>|\\\r\n])+(?<!\s)\1(?=[ \t\r\n\p{P}\p{S}]|$)(?![*_~])`;
const PAIR_SIGNS_OR_BLANK_LINE = new RegExp(
  String.raw`${PAIR}|([*_~])\2*|!\[|\]|(\r\n|\r(?!\n)|\n)[ \t]*(?=[\r\n])`,
  "gu",
);
const SIGNS_OR_ESCAPE = /([*_~])\1*|!\[|\]|\\[\s\S]/g;
// What neither these nor the letters hold may be either for another reader, which counts as well.
const SPACE = /[ \t\r\n]/;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const LETTER = /[\p{L}\p{N}]/u;
const parser = unified().use(remarkParse).use(remarkGfm);

/**
 * Counts the signs that may open and that may close emphasis, by the characters beside each run of
 * them, and the brackets that may open and close a picture.
 */
function signCounter(markdown: string) {
  let open = 0;
  let close = 0;
  let pictures = 0;
  let brackets = 0;
  return {
    add: (start: number, end: number) => {
      if (markdown[start] === "!") pictures++;
      else if (markdown[start] === "]") brackets++;
      if (!/[*_~]/.test(markdown[start]!)) return;
      const pair = markdown.codePointAt(start - 2) ?? 0;
      const before = pair > 0xffff ? String.fromCodePoint(pair) : (markdown[start - 1] ?? " ");
      const after = String.fromCodePoint(markdown.codePointAt(end) ?? 32);
      const opens = !SPACE.test(after) && (!PUNCTUATION.test(after) || !LETTER.test(before));
      const closes = !SPACE.test(before) && (!PUNCTUATION.test(before) || !LETTER.test(after));
      // Not the `_` inside a word.
      const isUnderscore = markdown[start] === "_";
      if (opens && !(isUnderscore && closes && LETTER.test(before))) open += end - start;
      if (closes && !(isUnderscore && opens && LETTER.test(after))) close += end - start;
    },
    areTooMany: () =>
      Math.min(open, close) > MAX_LOOSE_SIGNS || Math.min(pictures, brackets) > MAX_LOOSE_SIGNS,
  };
}

/** Whether a paragraph, which ends at a blank line at the latest, has signs enough to go too deep. */
function mayHoldTooManyMarks(markdown: string): boolean {
  let signs = signCounter(markdown);
  for (const match of markdown.matchAll(PAIR_SIGNS_OR_BLANK_LINE)) {
    if (match[1]) continue;
    if (match[3]) signs = signCounter(markdown);
    else {
      signs.add(match.index, match.index + match[0].length);
      if (signs.areTooMany()) return true;
    }
  }
  return false;
}

/**
 * Escapes the first marker past the deepest quote or list, on each line in there, and the signs of
 * emphasis and pictures past the deepest. The native renderer sets no limit of its own, and draws what is inside
 * by calling itself: a comment of thousands of `>` or `*` would take all of its stack.
 */
export function markdownWithBoundedNesting(markdown: string): string {
  if (!MAY_BE_TOO_DEEP.test(markdown) && !mayHoldTooManyMarks(markdown)) return markdown;
  const base = markdown.startsWith("\uFEFF") ? 1 : 0;
  const escapes = new Set<number>();
  const escapeAt = (at: number) => {
    TO_SIGN.lastIndex = at;
    if (TO_SIGN.test(markdown)) escapes.add(TO_SIGN.lastIndex);
  };
  const escapeLines = (node: MarkdownNode, quotes: number) => {
    let at = base + node.position!.start.offset!;
    let end = base + node.position!.end.offset!;
    // Not the line under a heading, which may be a `-`.
    if (node.type === "heading") while (end > at && !/[\r\n]/.test(markdown[end - 1]!)) end--;
    escapeAt(at);
    // Of a later line only the signs of the quotes around it are not text.
    const prefix = new RegExp(String.raw`[ \t]*(?:>[ \t]*){0,${quotes}}`, "y");
    for (LINE_END.lastIndex = at; LINE_END.test(markdown); LINE_END.lastIndex = at) {
      at = LINE_END.lastIndex;
      if (at >= end) break;
      prefix.lastIndex = at;
      prefix.test(markdown);
      escapeAt(prefix.lastIndex);
    }
  };
  const escapeMarks = (block: MarkdownNode) => {
    const found: number[] = [];
    const signs = signCounter(markdown);
    let isTooDeep = false;
    const collect = (start: number, end: number, isPicture = false) => {
      for (const match of markdown.slice(start, end).matchAll(SIGNS_OR_ESCAPE)) {
        const at = start + match.index;
        if (match[0].startsWith("\\") || (isPicture && !match[1])) continue;
        signs.add(at, at + match[0].length);
        // Before the bracket: a backslash before the `!` would leave a link.
        if (match[0] === "![") found.push(at + 1);
        if (!match[1]) continue;
        for (let index = 0; index < match[0].length; index++) found.push(at + index);
      }
    };
    const visit = (node: MarkdownNode, depth: number) => {
      if (node.type === "inlineCode" || !node.position) return;
      const start = base + node.position.start.offset!;
      const end = base + node.position.end.offset!;
      if (!("children" in node)) {
        collect(start, end, node.type === "image" || node.type === "imageReference");
        return;
      }
      // An address in `<…>`, where no sign is one and a backslash would be a part of it.
      if (node.type === "link" && markdown[start] === "<") return;
      const inside = MARKS.has(node.type) ? depth + 1 : depth;
      const first = node.children[0]?.position;
      const last = node.children.at(-1)?.position;
      if (inside > depth && inside > MAX_MARKS && first && last) {
        isTooDeep = true;
        collect(start, base + first.start.offset!);
        collect(base + last.end.offset!, end);
      }
      for (const child of node.children) visit(child, inside);
    };
    visit(block, 0);
    if (isTooDeep || signs.areTooMany()) for (const at of found) escapes.add(at);
  };
  const visit = (node: MarkdownNode, depth: number, quotes: number) => {
    if (depth >= MAX_CONTAINERS && TEXT_BLOCKS.has(node.type) && node.position) {
      escapeLines(node, quotes);
    }
    if (PROSE.has(node.type)) {
      escapeMarks(node);
      return;
    }
    if (!("children" in node)) return;
    const inside = CONTAINERS.has(node.type) ? depth + 1 : depth;
    const around = node.type === "blockquote" ? quotes + 1 : quotes;
    for (const child of node.children) visit(child, inside, around);
  };
  visit(parser.parse(markdown), 0, 0);
  let bounded = "";
  let from = 0;
  for (const at of [...escapes].sort((left, right) => left - right)) {
    bounded += `${markdown.slice(from, at)}\\`;
    from = at;
  }
  return bounded + markdown.slice(from);
}
