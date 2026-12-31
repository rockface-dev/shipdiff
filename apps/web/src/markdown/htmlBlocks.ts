import type { Nodes } from "hast";

export const VOID = new Set(
  "area base br col embed hr img input link meta source track wbr".split(" "),
);

// Unlike CommonMark, an HTML parser keeps `=` in an unquoted attribute value (`src=a.png?size=2`).
// As in an HTML parser, an attribute can follow a quoted value directly, and a `/` after a space
// or quote that does not end the tag (`<img src="a" / >`) separates attributes like a space.
const ATTRIBUTE =
  /(?:(?:[\t\n\f\r ]|(?<=[\t\n\f\r "'])\/(?!>))+|(?<=["']))[^\t\n\f\r "'>/=]+(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r "'<>`]+))?/;
const TAG_END = /(?:[\t\n\f\r ]|(?<=[\t\n\f\r "'])\/(?!>))*(\/?)>/;
const TAG = new RegExp(
  `<(\\/?)([a-zA-Z][\\w:-]*)((?:${ATTRIBUTE.source})*)${TAG_END.source}|<!--(?:-?>|[\\s\\S]*?-->)|<![^>]*>|<\\?[\\s\\S]*?\\?>`,
  "y",
);
const TAG_NAME = /<\/?[a-zA-Z][\w:-]*/y;
const ATTRIBUTE_OR_END = new RegExp(`${ATTRIBUTE.source}|(?:${TAG_END.source})`, "y");
const DECLARATION = /<![^>]*>/y;

/**
 * Reads the tag, comment or declaration at a `<`; ask from front to back. A `<` that nothing closes
 * would read the rest of the HTML, which is quadratic for a run of them, so what led to no end
 * once is not read again.
 */
export function tagReader(html: string): (at: number) => RegExpExecArray | null {
  const tag = new RegExp(TAG);
  // Looked up once: a search from every `<` for one far `>` is quadratic too.
  const lastEnd = html.lastIndexOf(">");
  let noCommentEnd = false;
  let noInstructionEnd = false;
  // Where the attributes of unclosed tags begin and end: from there, no other tag closes either.
  const unclosed = new Set<number>();
  const closes = (at: number) => {
    TAG_NAME.lastIndex = at;
    if (!TAG_NAME.test(html)) return false;
    const read: number[] = [];
    for (let next = TAG_NAME.lastIndex; !unclosed.has(next); next = ATTRIBUTE_OR_END.lastIndex) {
      read.push(next);
      ATTRIBUTE_OR_END.lastIndex = next;
      const match = ATTRIBUTE_OR_END.exec(html);
      if (match?.[1] !== undefined) return true;
      if (!match) break;
    }
    for (const position of read) unclosed.add(position);
    return false;
  };
  return (at) => {
    if (at > lastEnd) return null;
    const next = html[at + 1];
    if (next === "?") {
      noInstructionEnd ||= html.indexOf("?>", at + 2) < 0;
      if (noInstructionEnd) return null;
    } else if (next === "!") {
      noCommentEnd ||= html.startsWith("--", at + 2) && html.indexOf("-->", at + 4) < 0;
      if (noCommentEnd) {
        DECLARATION.lastIndex = at;
        return DECLARATION.exec(html);
      }
    } else if (unclosed.size > 0 && !closes(at)) return null;
    tag.lastIndex = at;
    const match = tag.exec(html);
    if (!match) closes(at);
    return match;
  };
}

// Start tags an HTML parser closes an open `<p>` for.
export const CLOSES_PARAGRAPH = new Set(
  "address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p plaintext pre search section summary table ul xmp dd dt".split(
    " ",
  ),
);

const HEADING = /^h[1-6]$/;
const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
const LISTS = new Set(["ul", "ol", "dl", "menu"]);
const LIST_ITEMS = new Set(["li", "dd", "dt"]);
const TABLE_PARENTS = new Map<string, readonly string[]>([
  ["col", []],
  ["td", ["tr"]],
  ["th", ["tr"]],
  ["tr", ["thead", "tbody", "tfoot", "table"]],
  ...["thead", "tbody", "tfoot", "caption", "colgroup"].map((tag) => [tag, ["table"]] as const),
]);
const RUBY_PARTS = new Set(["rb", "rp", "rt", "rtc"]);
// What keeps `</p>` from closing a `<p>` around it.
const PARAGRAPH_SCOPE = [
  "applet",
  "caption",
  "table",
  "td",
  "th",
  "marquee",
  "object",
  "template",
  "button",
];

/** Roughly how much an element adds to a block's size, in characters of text. */
const ELEMENT_SIZE = 8;

export function hastSize(node: Nodes): number {
  let size = 0;
  const pending: Nodes[] = [node];
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (next.type === "text") size += next.value.length;
    else if ("children" in next) {
      size += ELEMENT_SIZE;
      for (const child of next.children) pending.push(child);
    }
  }
  return size;
}

export interface HtmlBlock {
  readonly tagName: string;
  readonly start: number;
  readonly end: number;
  /** Characters of text, plus ELEMENT_SIZE for each element. */
  readonly size: number;
}

/** The open elements, counted by name: looking through thousands at every tag is quadratic. */
class OpenTags {
  readonly names: string[] = [];
  private readonly counts = new Map<string, number>();

  push(name: string) {
    this.names.push(name);
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
  }

  closeTo(length: number) {
    while (this.names.length > length) {
      const name = this.names.pop()!;
      this.counts.set(name, this.counts.get(name)! - 1);
    }
  }

  has(name: string) {
    return (this.counts.get(name) ?? 0) > 0;
  }

  hasAny(names: Iterable<string>) {
    for (const name of names) if (this.has(name)) return true;
    return false;
  }
}

/** Whether an HTML parser may close or drop an element for this start tag, given what is open. */
function mayImplyEndTag(tagName: string, open: OpenTags): boolean {
  const parent = open.names.at(-1);
  if (tagName === "a") return open.has("a");
  if (CLOSES_PARAGRAPH.has(tagName) && open.has("p")) return true;
  if (LIST_ITEMS.has(tagName)) return !LISTS.has(parent ?? "") && open.hasAny(LIST_ITEMS);
  if (HEADING.test(tagName)) return HEADING.test(parent ?? "");
  const parents = TABLE_PARENTS.get(tagName);
  if (parents) return !parents.includes(parent ?? "");
  return RUBY_PARTS.has(tagName);
}

/**
 * The top-level elements of Words' HTML, found without building a tree, which costs several times
 * what Words does. This follows only tags that nest as written; `readBlock` reads one whose raw
 * HTML relies on an HTML parser's implied end tags, and returns where it ends and its size.
 */
export function htmlBlocks(
  html: string,
  readBlock: (start: number) => { readonly end: number; readonly size: number },
): HtmlBlock[] {
  const blocks: HtmlBlock[] = [];
  const tagAt = tagReader(html);
  const open = new OpenTags();
  let svgDepth = 0;
  let start = 0;
  let blockTag = "";
  let size = 0;
  let last = 0;
  for (let at = html.indexOf("<"); at >= 0; at = html.indexOf("<", last)) {
    const parent = open.names.at(-1);
    size += at - last;
    // Most tags are Words' own, `<p>` or `</p>`, which need no pattern to read.
    if (
      parent !== undefined &&
      html.charCodeAt(at + 1) === 47 &&
      html.startsWith(parent, at + 2) &&
      html.charCodeAt(at + 2 + parent.length) === 62
    ) {
      last = at + 3 + parent.length;
      open.closeTo(open.names.length - 1);
      if (parent === "svg") svgDepth--;
    } else {
      const match = tagAt(at);
      if (!match) {
        last = at + 1;
        size++;
        continue;
      }
      last = at + match[0].length;
      const tagName = match[2]?.toLowerCase();
      if (!tagName) continue;
      let implied = false;
      if (match[1]) {
        const heading = HEADING.test(tagName);
        implied = heading && open.hasAny(HEADINGS);
        const opened = open.has(tagName) ? open.names.lastIndexOf(tagName) : -1;
        if (opened < 0 && !implied) continue;
        const closed = open.names.slice(Math.max(opened, 0));
        implied ||= tagName === "p" && closed.some((name) => PARAGRAPH_SCOPE.includes(name));
        if (!implied) {
          svgDepth -= closed.filter((name) => name === "svg").length;
          open.closeTo(opened);
        }
      } else {
        const inSvg = svgDepth > 0 || tagName === "svg";
        if (open.names.length === 0) {
          // An HTML parser ignores table parts outside a table.
          if (TABLE_PARENTS.has(tagName)) continue;
          start = at;
          blockTag = tagName;
          size = 0;
        }
        // An `<a>` without attributes is text unless it closes, and SVG tags keep their case.
        implied =
          (tagName === "a" && !match[3]?.trim()) ||
          (inSvg ? tagName !== match[2] : mayImplyEndTag(tagName, open));
        size += ELEMENT_SIZE;
        if (!implied && !VOID.has(tagName) && (!match[4] || !inSvg)) {
          open.push(tagName);
          if (tagName === "svg") svgDepth++;
        }
      }
      if (implied) {
        ({ end: last, size } = readBlock(start));
        open.closeTo(0);
        svgDepth = 0;
      }
    }
    if (open.names.length === 0) blocks.push({ tagName: blockTag, start, end: last, size });
  }
  if (open.names.length > 0) {
    blocks.push({ tagName: blockTag, start, end: html.length, size: size + html.length - last });
  }
  return blocks;
}
