// oxlint-disable effecttsgo/node-builtin-import -- Telling two names of one file apart needs bigint lstat, which FileSystem lacks.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

const fold = (entry: string) => entry.normalize("NFC").toLowerCase();

/** `changes` is what `git diff-tree -r -z --name-status --no-renames` says of a clean checkout. */
const replacesUntracked = (root: string, changes: string): boolean => {
  const added: Array<string> = [];
  const removed = new Map<string, Array<string>>();
  const fields = changes.split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const entry = fields[index + 1]!;
    // "T" is both: a submodule that becomes a file or a link goes with all that lies in it.
    if (fields[index] !== "D") added.push(entry);
    if (fields[index] !== "A") {
      removed.set(fold(entry), [...(removed.get(fold(entry)) ?? []), entry]);
    }
  }
  const stat = (entry: string) =>
    NodeFS.lstatSync(NodePath.join(root, entry), { bigint: true, throwIfNoEntry: false });
  // Where case does not count, a tracked file that is only renamed answers to its new name too.
  const isTracked = (entry: string, info: NodeFS.BigIntStats) =>
    (removed.get(fold(entry)) ?? []).some((name) => {
      if (name === entry) return true;
      const other = stat(name);
      return other !== undefined && other.ino === info.ino && other.dev === info.dev;
    });
  const holdsUntracked = (entry: string): boolean => {
    const info = stat(entry);
    if (info === undefined) return false;
    if (!info.isDirectory()) return !isTracked(entry, info);
    return NodeFS.readdirSync(NodePath.join(root, entry)).some((name) =>
      holdsUntracked(`${entry}/${name}`),
    );
  };
  const folders = new Set<string>();
  return added.some((entry) => {
    // A file or a link where the target needs a folder is replaced as well.
    for (let end = entry.indexOf("/"); end !== -1; end = entry.indexOf("/", end + 1)) {
      const parent = entry.slice(0, end);
      if (folders.has(parent)) continue;
      const info = stat(parent);
      if (info === undefined) return false;
      if (!info.isDirectory()) return !isTracked(parent, info);
      folders.add(parent);
    }
    return holdsUntracked(entry);
  });
};

/**
 * Whether `git read-tree -m -u` from one commit to another would replace an ignored file. It does
 * so without a word, `git status` does not list them, and Git has no option against it.
 */
export const replacesIgnoredFiles = Effect.fn("replacesIgnoredFiles")(function* <E>(
  git: (args: ReadonlyArray<string>) => Effect.Effect<{ readonly stdout: string }, E>,
  from: string,
  to: string,
) {
  const root = (yield* git(["rev-parse", "--show-toplevel"])).stdout.replace(/\r?\n$/, "");
  const { stdout } = yield* git([
    "-c",
    "diff.relative=false",
    "diff-tree",
    // Else "ignore = all" in .gitmodules hides a new submodule.
    "--ignore-submodules=none",
    "-r",
    "-z",
    "--name-status",
    "--no-renames",
    "--diff-filter=ADT",
    from,
    to,
  ]);
  // What cannot be looked at counts as in the way.
  return yield* Effect.try({
    try: () => replacesUntracked(root, stdout),
    catch: () => "unreadable" as const,
  }).pipe(Effect.orElseSucceed(() => true));
});
