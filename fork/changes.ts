// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node tooling run by fork/patches.sh and before install: no Effect runtime, only built-ins.
// Writes fork/CHANGES.md, the page that lists what this fork changes, from the patches and from
// fork/changes.json (the group and the sentence of each patch).
//   node fork/changes.ts                      write the page
//   node fork/changes.ts --check              write nothing; exit 1 when the page is not what it would write
//   node fork/changes.ts --patches <folder>   the patches of another folder (fork/patches.sh export)
// A patch without a sentence, or a sentence without a patch, stops it, and nothing is written.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const DATA = "fork/changes.json";
const PAGE = "fork/CHANGES.md";
const UPSTREAM = "https://github.com/pingdotgg/t3code";

interface Changes {
  /** What is different and why, one sentence or two each. */
  readonly intro: ReadonlyArray<string>;
  /** In the order of the page. `changes`: a patch's file name and its sentence. */
  readonly groups: ReadonlyArray<{
    readonly title: string;
    readonly changes: Readonly<Record<string, string>>;
  }>;
  /** What fork/apply.ts writes, by hand: nothing holds these to that script. */
  readonly settings: ReadonlyArray<string>;
}

// Upstream's command or data folder, where a reader would take it for ours. A patch's subject stands in
// the notes of a release. In the source the command is upstream's, so a subject easily says it.
const THEIRS =
  /(?<![\w./@:#-])(?<!npm's |npx )t3(?![\w/@-]|\.(?!exe)\w)|\/bin\/t3(?![\w/-])|(?<!official `?)~\/\.t3(?![\w-]|\.\w)/;

/** A patch's subject in one line. Git folds a long one, and writes one with other than ASCII letters in code. */
const subjectOf = (patch: string) =>
  (/^Subject: (.*(?:\n .*)*)/m.exec(patch)?.[1] ?? "")
    .replace(/\?=\n =\?UTF-8\?q\?/gi, "")
    .replace(/=\?UTF-8\?q\?(.*?)\?=/gi, (_, coded: string) =>
      decodeURIComponent(
        coded
          .replace(/%/g, "%25")
          .replace(/_/g, " ")
          .replace(/=([0-9A-F]{2})/gi, "%$1"),
      ),
    )
    .replace(/\n /g, " ");

/**
 * Whose a patch is, by its `Kind:`. For a temporary one also the upstream issues and pull requests
 * its `Upstream:` paragraph names, or what is wrong when it says nothing of them.
 */
function kindOf(
  patch: string,
): { readonly ours: boolean; readonly text: string } | { readonly wrong: string } {
  const head = patch.split("\ndiff --git ")[0] ?? "";
  const kind = /^Kind: *(temporary|fork-only|incompatible)\b/m.exec(head);
  if (kind === null) return { wrong: 'no "Kind:" line that this script knows' };
  if (kind[1] !== "temporary") return { ours: true, text: "_Ours._" };
  const upstream = /^Upstream:.*(?:\n(?!\n|[A-Z][A-Za-z-]*:).+)*/m.exec(head)?.[0] ?? "";
  const numbers = upstream.match(/#\d+/g) ?? [];
  const none = /^Upstream: *none known\b/.test(upstream);
  if (none ? numbers.length > 0 : numbers.length === 0) {
    return {
      wrong:
        'temporary, so it needs a line of its own after "Kind:" with T3 Code\'s issues and pull requests about the same fault, "Upstream: #12, #34 (closed).", or "Upstream: none known."',
    };
  }
  const issues = [...new Set(numbers)].map(
    (issue) => `[T3 Code ${issue}](${UPSTREAM}/issues/${issue.slice(1)})`,
  );
  const see = issues.length === 0 ? "" : ` See ${issues.join(", ")}.`;
  return { ours: false, text: `_Temporary._${see}` };
}

/** The page, or what is wrong. `patches`: the folder with the patches and their list. */
function makePage(
  root: string,
  patches: string,
): { page: string; problems: ReadonlyArray<string> } {
  const problems: string[] = [];
  const data = JSON.parse(NodeFS.readFileSync(NodePath.join(root, DATA), "utf8")) as Changes;
  const list = NodePath.join(patches, ".patches");
  const names = (NodeFS.existsSync(list) ? NodeFS.readFileSync(list, "utf8") : "")
    .split("\n")
    .map((line) => line.replace(/#.*|\s/g, ""))
    .filter((name) => name !== "");
  const left = new Set(names);
  let ours = 0;
  const groups = data.groups.map(({ title, changes }) => {
    const lines = Object.entries(changes).map(([name, sentence]) => {
      if (!left.delete(name)) {
        const why = names.includes(name)
          ? "stands there twice: keep one of the two lines"
          : "is not in fork/patches/.patches: take its line out";
        problems.push(`${DATA}: ${name} ${why}`);
        return "";
      }
      if (!/^\S.*[.)]$/.test(sentence)) {
        problems.push(`${DATA}: ${name} needs a sentence on one line, with a full stop`);
      }
      const patch = NodeFS.readFileSync(NodePath.join(patches, name), "utf8");
      for (const [what, text] of [
        ["subject", subjectOf(patch)],
        ["sentence", sentence],
      ] as const) {
        if (!THEIRS.test(text)) continue;
        problems.push(
          `${name}: its ${what} names T3 Code's command or folder; write "shipdiff" or "~/.shipdiff"`,
        );
      }
      const kind = kindOf(patch);
      if ("wrong" in kind) {
        problems.push(`${name}: ${kind.wrong}`);
        return "";
      }
      if (kind.ours) ours += 1;
      return `- ${sentence} ${kind.text} [${name.replace(/\.patch$/, "")}](./patches/${name})`;
    });
    return `### ${title}\n\n${lines.join("\n")}\n`;
  });
  for (const name of left) {
    problems.push(
      `${DATA}: ${name} is missing. Add to the "changes" of the group it belongs to: "${name}": "<one plain sentence: what was wrong for a person, and what happens now>"`,
    );
  }
  const page = `# What Ship Different changes in T3 Code

<!-- Generated by fork/changes.ts from fork/patches and fork/changes.json. Do not edit: change those, then run \`node fork/changes.ts\`. -->

This page is generated by \`fork/changes.ts\`; do not edit it.

${data.intro.join(" ")}

## Changes to the code

There are ${names.length}, each a file in [fork/patches](./patches). The ${ours} marked _Ours_ belong to this fork. The other ${names.length - ours} are marked _Temporary_: they go away once T3 Code does the same itself, or once what their file names has happened. Where T3 Code has a report or a proposal on the same fault that we know of, it is linked. Each file begins with what it is for, what it does not cover, and how to check it.

${groups.join("\n")}
## Settings, names and texts

These are not patches. [fork/apply.ts](./apply.ts) writes them into T3 Code's files when this fork is rebuilt or a program is built from it, mostly from [fork/identity.json](./identity.json).

${data.settings.map((line) => `- ${line}`).join("\n")}

## How this page is made

\`bash fork/patches.sh export\` writes it whenever the patches change, and \`node fork/changes.ts\` writes it alone. The names of the patches, whose they are and the links to T3 Code come from the patches, the sentences and groups from [fork/changes.json](./changes.json). A patch without a sentence stops the export, and so does a temporary one that does not say what T3 Code knows of its fault. A page that does not fit the patches stops the next rebuild of this fork and fails its checks on GitHub. How the fork is built: [fork/README.md](./README.md).
`;
  return { page, problems };
}

/** What is wrong with the page as it stands: nothing, when it is what this script would write. */
export function changesPageProblems(root: string): ReadonlyArray<string> {
  const { page, problems } = makePage(root, NodePath.join(root, "fork/patches"));
  if (problems.length > 0) return problems;
  const file = NodePath.join(root, PAGE);
  return NodeFS.existsSync(file) && NodeFS.readFileSync(file, "utf8") === page
    ? []
    : [`${PAGE}: does not fit the patches and ${DATA}: run \`node fork/changes.ts\` and commit it`];
}

if (import.meta.main) {
  const root = NodePath.join(import.meta.dirname, "..");
  const at = process.argv.indexOf("--patches");
  const patches = at < 0 ? NodePath.join(root, "fork/patches") : (process.argv[at + 1] ?? "");
  const checkOnly = process.argv.includes("--check");
  const { page, problems } = makePage(root, patches);
  const found = checkOnly ? changesPageProblems(root) : problems;
  if (found.length > 0) {
    console.error(`fork/changes.ts: nothing was written:\n- ${found.join("\n- ")}`);
    process.exit(1);
  }
  if (!checkOnly) NodeFS.writeFileSync(NodePath.join(root, PAGE), page);
  console.log(`fork/changes.ts: ${PAGE} ${checkOnly ? "fits" : "is written"}.`);
}
