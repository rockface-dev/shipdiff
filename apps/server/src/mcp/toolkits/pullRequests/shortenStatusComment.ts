import { replaceHtmlComments } from "@t3tools/shared/String";

// Code comes first so that markup quoted in it stays text. A quoted attribute can hold `<` and `>`;
// the plain `<details` form after it is for a tag with an unclosed quote, or one that never ends.
// Only a comment's start is matched: a search for its end from every unclosed one would be quadratic.
const MARKUP =
  /```[\s\S]*?```|`[^`\n]*`|(<!--)|(<details\b(?:[^<>"']|(?:"[^"\n]*"|'[^'\n]*')(?=[\s/>]))*>|<details\b[^>]*(?:>|$))|(<\/details\s*>)/gi;

// Where the first `<summary` finds no closing tag, no later one does.
const summaryContent = (details: string) =>
  /^<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i.exec(
    details.slice(details.search(/<summary\b/i)),
  )?.[1] ?? "";

// Quoted values are read whole so text like alt="Passed" in a title cannot supply the status. The tag
// and its attributes are matched apart: one pattern for both is quadratic on a tag that never closes.
const IMAGE = /<img(?=\s)((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;

const altOf = (attributes: string) => {
  for (const [, name, double, single, bare] of attributes.matchAll(ATTRIBUTE)) {
    if (name?.toLowerCase() === "alt") return double ?? single ?? bare ?? "";
  }
  return "";
};

const summaryOf = (details: string) =>
  replaceHtmlComments(summaryContent(details), " ")
    // An icon's alt text can be the only thing that says "failed".
    .replace(IMAGE, (_, attributes: string) => ` ${altOf(attributes)} `)
    .replace(/<[^>]*>?/g, (tag) => (tag.endsWith(">") ? " " : tag))
    .replace(/(?:\s|&nbsp;)+/g, " ")
    .trim() || "Details";

/** About what the cursor for the full text adds to the result. */
const MIN_SAVED_CHARS = 100;

/**
 * Leaves out what the comment's author kept out of the first view: HTML comments, and the inside
 * of a collapsed `<details>`. Each block keeps its summary and says how much is missing.
 */
export function shortenStatusComment(body: string): string {
  let short = "";
  let copied = 0;
  let depth = 0;
  let opened = 0;
  const markup = new RegExp(MARKUP);
  const lastCommentEnd = body.lastIndexOf("-->");
  for (let match = markup.exec(body); match !== null; match = markup.exec(body)) {
    const [text, comment, open, close] = match;
    let end = match.index + text.length;
    if (comment !== undefined) {
      if (end > lastCommentEnd) continue;
      end = markup.lastIndex = body.indexOf("-->", end) + 3;
    }
    if (open !== undefined) {
      // Without a `>` after it, nothing below can follow either.
      if (!open.endsWith(">")) break;
      // `<details open>` is in the first view; collapsed blocks inside it are not.
      if (
        depth === 0 &&
        /\sopen(?=[\s=/>])/i.test(open.replace(/=\s*("[^"]*"?|'[^']*'?|[^\s>]+)/g, " "))
      )
        continue;
      if (depth === 0) opened = match.index;
      depth += 1;
    } else if (close !== undefined && depth > 0) {
      depth -= 1;
      if (depth > 0) continue;
      const details = body.slice(opened, end);
      const marker = `[${summaryOf(details)}: ${details.length} characters left out, read with fullTextCursor]`;
      if (marker.length >= details.length) continue;
      short += body.slice(copied, opened) + marker;
      copied = end;
    } else if (comment !== undefined && depth === 0) {
      short += body.slice(copied, match.index);
      copied = end;
    }
  }
  short = (short + body.slice(copied)).replace(/\n{3,}/g, "\n\n").trim();
  return body.length - short.length < MIN_SAVED_CHARS ? body : short;
}
