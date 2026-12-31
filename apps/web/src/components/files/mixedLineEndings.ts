import { uniformLineEndings } from "@pierre/diffs";
import { diffArrays } from "diff";

/** Past this many changed lines the changed part is matched by place, which takes no time. */
const MAX_EDIT_LENGTH = 2_000;

/** Each line's text and the ending after it, which is empty for the last line. */
function linesOf(text: string) {
  const texts: string[] = [];
  const endings: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    texts.push(text.slice(start, match.index));
    endings.push(match[0]);
    start = match.index + match[0].length;
  }
  texts.push(text.slice(start));
  endings.push("");
  return { texts, endings };
}

/**
 * The editor gives every line the ending of the first one. For a file that mixes them this puts
 * the endings of `loaded` back: an unchanged line keeps its own, a changed line that of the line
 * it replaces, and a new line takes the ending of the line before it.
 */
export function keepLineEndings(loaded: string, edited: string): string {
  if (uniformLineEndings(loaded) === loaded) return edited;
  const before = linesOf(loaded);
  const after = linesOf(edited);
  const kept: Array<string | undefined> = [];

  const shorter = Math.min(before.texts.length, after.texts.length);
  let head = 0;
  while (head < shorter && before.texts[head] === after.texts[head]) {
    kept[head] = before.endings[head];
    head += 1;
  }
  let beforeEnd = before.texts.length;
  let afterEnd = after.texts.length;
  while (
    beforeEnd > head &&
    afterEnd > head &&
    before.texts[beforeEnd - 1] === after.texts[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
    kept[afterEnd] = before.endings[beforeEnd];
  }

  // Of more lines than before the last ones are new, which take the ending before them. Of fewer
  // lines the last ones are left, so that joined lines keep the break after them.
  const replaceLines = (removed: number, added: number, beforeAt: number, afterAt: number) => {
    const replaced = Math.min(removed, added);
    for (let line = 0; line < replaced; line += 1) {
      kept[afterAt - added + line] = before.endings[beforeAt - replaced + line];
    }
  };
  const changes = diffArrays(
    before.texts.slice(head, beforeEnd),
    after.texts.slice(head, afterEnd),
    { maxEditLength: MAX_EDIT_LENGTH },
  );
  if (changes === undefined) {
    replaceLines(beforeEnd - head, afterEnd - head, beforeEnd, afterEnd);
  } else {
    let beforeAt = head;
    let afterAt = head;
    let removed = 0;
    let added = 0;
    for (const change of changes) {
      const count = change.value.length;
      if (change.removed) removed += count;
      else if (change.added) added += count;
      else {
        replaceLines(removed, added, beforeAt, afterAt);
        removed = 0;
        added = 0;
        for (let line = 0; line < count; line += 1) {
          kept[afterAt + line] = before.endings[beforeAt + line];
        }
      }
      if (!change.added) beforeAt += count;
      if (!change.removed) afterAt += count;
    }
    replaceLines(removed, added, beforeAt, afterAt);
  }

  let ending = before.endings[0]!;
  let text = "";
  for (const [line, content] of after.texts.entries()) {
    if (line === after.texts.length - 1) return text + content;
    // The old last line has no ending to give when lines were added after it.
    ending = kept[line] || ending;
    // An empty line's LF right after a lone CR would read as one break, and the line be gone.
    const merges = content === "" && ending === "\n" && text.endsWith("\r");
    text += content + (merges ? "\r\n" : ending);
  }
  return text;
}
