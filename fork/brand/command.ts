// The command in sentences ("run `t3 up`", "The t3@1.2.3 update failed"), in every language. Its
// name is short and also the name of variables, folders and values, so it is renamed only where
// what stands round it is a sentence's. The values (the file's name, "t3" as code) are lines in
// sites.ts. Why and how: fork/README.md, "Names the system keeps".
import { matchesInLine } from "./sites.ts";
import type { ForkBrandName } from "./vite-plugin.ts";

// Characters of languages that write no space round a word, and marks like « and “.
const WIDE = String.raw`\u0080-\uffff`;
// The word begins after a space, a quote or a mark, or right after the escape of a break; never in
// a path, an address or a longer name, nor where npm is asked for its package.
const START = String.raw`(?:(?<![\w$./@:#~&?=+-])|(?<=(?<!\\)\\[nrt]))(?<!npx )(?<!-g )`;
// Words and signs that follow a variable and a space in code.
const CODE = String.raw`(?:as|in|of|instanceof|extends)\b|from (?!this\b)`;
const AFTER = [
  // A word, a flag, a value put in, a mark, a number. "$" is the end of a text the wrapper holds:
  // it takes a sentence in pieces, each without its quotes.
  String.raw`(?= (?:(?!${CODE})(?:--|\.\/)?[A-Za-z0-9(<{$"\\${"`"}${WIDE}]|%[sd]|$))`,
  // The end of quoted code, of the sentence, or of the text.
  String.raw`(?=\\?${"`"})(?<=[\s\\${WIDE}"(]\\?${"`"}SPELLING)`,
  String.raw`(?<=[\s${WIDE}]SPELLING)(?=["'](?![\w])|[.?](?:["'${"`"}\s]|\\n)|: \$\{|$)`,
  // A version, in code (`t3@${version}`) and in a catalogue ("t3@", ["version"]).
  String.raw`(?=@(?:[{$\d]|["${"`"}]|$))`,
  String.raw`(?=[${WIDE}])`,
  // How German and Swedish write "the t3 command", and the example of a branch's prefix.
  String.raw`(?=-(?:[A-Z]|kommando))`,
  String.raw`(?<=[\s${WIDE}]SPELLING)(?=\/(?:add-search|[ ${WIDE}]))`,
];
// A command alone as an element's whole text: in the page's code, and in a catalogue.
const ELEMENT = String.raw`(?<=(?:\bchildren|\bc|"c"): ")SPELLING(?=")`;

const command = (spelling: string) =>
  `(?:${START}${spelling}(?:${AFTER.join("|")})|${ELEMENT})`.replaceAll("SPELLING", spelling);

// The name a person gives our tool server in another app, where the instructions write it.
const inOtherApps = (spelling: string) =>
  `(?<=mcp (?:add|login) )${spelling}|(?<=[ ${WIDE}])${spelling}(?=[ ${WIDE}])`;

export const commandNames = (names: {
  readonly command: string;
  readonly toolServer: string;
  readonly installScriptBaseUrl: string;
}): ReadonlyArray<ForkBrandName> => [
  { upstream: "t3", ours: names.command, pattern: command, sentence: true },
  { upstream: "t3code", ours: names.toolServer, pattern: inOtherApps, sentence: true },
  // We publish nothing to npm. Another spelling than the app's own install command, so that each
  // of our texts still stands for one of upstream's. A Mac has no `wget`.
  {
    upstream: "npx t3@latest",
    ours: `curl -LsSf ${names.installScriptBaseUrl}/install.sh | sh`,
    sentence: true,
  },
];

// The words the settings search looks in name T3 Connect in small letters ("... saved t3 connect"),
// where the rule above reads a command. Nobody sees them, so our command and our name both stand
// there, as people type either. Such a text has no capital before the name; one that begins with it
// goes on for three words or more, which no command does.
const WORD = String.raw`[\w${WIDE}]+`;
const QUOTES = "\"'`";
const inSearchWords = (spelling: string) =>
  [
    `(?=${spelling})(?<=(?:^|[${QUOTES}])[^A-Z${QUOTES}]+ )${spelling}(?=[${QUOTES} ]|$)`,
    `(?=${spelling})(?<=^|[${QUOTES}])${spelling}(?=(?: ${WORD}){3})`,
  ].join("|");

export const searchWords = (names: {
  readonly command: string;
  readonly connectLabel: string;
}): ForkBrandName => ({
  upstream: "t3 connect",
  ours: `${names.command} ${names.connectLabel.toLowerCase()}`,
  pattern: inSearchWords,
  sentence: true,
});

// Where the word is a variable: declared or returned, a key, compared, or bare between signs.
const VARIABLE = [
  String.raw`(?<=(?:\b(?:const|let|return)|\{) t3)`,
  String.raw`(?=: | (?:[=!?}]|(?:as|in|of) ))`,
  String.raw`(?<=[,=:?>] t3)(?=[,;)\]]|$)`,
  String.raw`(?<=^ *t3)(?=,?$)`,
].join("|");
const LEFT = new RegExp(
  String.raw`(?<![\w./@$-])t3(?!${VARIABLE})(?:\.(?:exe|cmd))?(?![\w/-]|\.[\w$])(?:(?=[\s${"`"}])|(?<=[\s${"`"}]t3[.a-z]*))`,
  "gm",
);

/**
 * What the rule above may miss: the command with a blank or a backtick on one side and any sign on
 * the other. Looser than the rule on purpose, which cannot find its own gaps. Each match, with
 * what stands before it.
 */
export const commandLeft = (text: string) => matchesInLine(text, LEFT);
