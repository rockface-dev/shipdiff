// The help pages (docs/user) with our product's names, by the build's own rule, so a sentence upstream
// adds follows by itself. What the rule cannot decide stays upstream's, and stops our builds.
// Why and how: fork/README.md, "Names in the help pages".
import { renameText, type ForkBrandName } from "./vite-plugin.ts";

// Where a page speaks of upstream's product or company itself.
const UPSTREAMS = [
  "an unofficial fork of T3 Code",
  "T3 Code's trademarks",
  "our name for T3 Code",
  "** for T3 Connect",
  "T3 Tools",
  // The skill: what a workflow's file imports, the script's object again.
  "from T3 or Effect",
  // SECURITY.md: a header's name, which other programs send, and where a report about upstream goes.
  "T3-Mode-Limit",
  "Problems in the official T3 Code",
];
// Sentences that mention upstream and mean our product all the same.
const OURS: ReadonlyArray<string> = [];
// The object a workflow's script gets is called T3 in every build.
const SCRIPT_OBJECT = /\bT3(?=\.[a-z])|(?<== )T3(?=;)|(?<=`)T3(?=`)/g;
// Beside our product's name, these words may mean that the sentence is about upstream's.
const DOUBT =
  /\b(?:un)?official (?:T3|app|build|project|release|version|website)|\bupstream|pingdotgg|\btrademark/i;

const NAME = /\bT3\b/;
const HOLD = "\u0000";
const hold = (text: string) => {
  const held: Array<string> = [];
  const keep = (match: string) => `${HOLD}${held.push(match) - 1}${HOLD}`;
  let next = text.replace(SCRIPT_OBJECT, keep);
  for (const words of UPSTREAMS) next = next.replaceAll(words, keep);
  return {
    text: next,
    release: (done: string) =>
      done.replace(new RegExp(`${HOLD}(\\d+)${HOLD}`, "g"), (_match, at) => held[Number(at)] ?? ""),
  };
};

/** A heading's address on its page, as GitHub writes it. */
const slugOf = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replaceAll(" ", "-");

/** The addresses of a page's headings, in order; a heading that is there twice gets a number. */
export function addresses(text: string): ReadonlyArray<string> {
  const seen = new Map<string, number>();
  return Array.from(text.replace(/^ *```[\s\S]*?^ *```/gm, "").matchAll(/^#+ (.*)$/gm), (match) => {
    const slug = slugOf(match[1] ?? "");
    const times = seen.get(slug) ?? 0;
    seen.set(slug, times + 1);
    return times === 0 ? slug : `${slug}-${times}`;
  });
}

export interface RenamedPage {
  readonly text: string;
  /** Headings whose address changed: the old one, and the new one. */
  readonly moved: ReadonlyMap<string, string>;
}

/** A name that stands across a line's end ("T3\nCode can't") on the first line, as the rule reads one. */
const joinNames = (text: string, names: ReadonlyArray<ForkBrandName>) =>
  names
    .filter(({ upstream }) => upstream.includes(" "))
    .reduce((joined, { upstream }) => {
      const broken = upstream.replace(" ", "\\n( *)");
      return joined.replace(
        new RegExp(`\\b${broken}(?![A-Za-z0-9])(\\S*)( ?)`, "g"),
        (_match, indent: string, end: string, space: string) =>
          `${upstream}${end}${space === "" ? "" : `\n${indent}`}`,
      );
    }, text);

/** A page with our names. A sentence the rule cannot decide stays upstream's: see undecidedLines. */
export function renamePage(text: string, names: ReadonlyArray<ForkBrandName>): RenamedPage {
  const { text: open, release } = hold(joinNames(text, names));
  const isDoubtful = (sentence: string) =>
    NAME.test(sentence) &&
    (DOUBT.test(sentence) || /T3 Chat/.test(sentence)) &&
    !OURS.some((words) => sentence.includes(words));
  const next = release(
    open
      .split(/(?<=[.!?])(?=\s)|(?=\n)/)
      .map((part) => (isDoubtful(part) ? part : renameText(part, names, []).text))
      .join(""),
  );
  const [before, now] = [addresses(text), addresses(next)];
  const moved = new Map(
    before.flatMap((old, at) => {
      const ours = now[at];
      return ours === undefined || ours === old ? [] : [[old, ours] as const];
    }),
  );
  return { text: next, moved };
}

/** The lines of a finished page that still say upstream's name and nobody decided, with number. */
export function undecidedLines(text: string): ReadonlyArray<string> {
  const { text: open, release } = hold(text);
  return open
    .split("\n")
    .flatMap((line, at) => (NAME.test(line) ? [`${at + 1}: ${release(line)}`] : []));
}

/** The links of a page to headings, its own and other pages', with the headings' new addresses. */
export function followHeadings(
  page: string,
  text: string,
  moved: ReadonlyMap<string, ReadonlyMap<string, string>>,
): string {
  return text.replace(
    /(\]\((?:\.\/)?([a-z0-9-]+)?(?:\.md)?#)([^)\s]+)(?=\))/gi,
    (match, start: string, other: string | undefined, address: string) => {
      const ours = moved.get(other ?? page)?.get(address);
      return ours === undefined ? match : `${start}${ours}`;
    },
  );
}
