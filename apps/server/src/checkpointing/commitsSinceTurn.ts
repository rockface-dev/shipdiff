import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

/** What a rewind leaves of the snapshot at a turn's end. Storage cleanup takes it with the thread. */
export const turnEndRef = (checkpointRef: CheckpointRef) =>
  CheckpointRef.make(`${checkpointRef}-end`);

/**
 * The paths that commits changed since a message, and neither its discarded turns nor anyone between
 * them without a commit, such as those of a merge. A turn's own commits do not count, nor its work
 * that the user committed. None when a snapshot is missing: the two cannot be told apart then.
 */
export const changedOnlyByCommits = Effect.fn("changedOnlyByCommits")(
  function* <E>(input: {
    readonly git: (args: ReadonlyArray<string>) => Effect.Effect<string, E>;
    /** The folder as the message found it, or the checkpoint before that. */
    readonly checkpointRef: CheckpointRef;
    /** The commit the folder was on then. */
    readonly head: string | undefined;
    /** The discarded runs that started, in their order. */
    readonly runOrdinals: ReadonlyArray<number>;
  }) {
    const none: ReadonlySet<string> = new Set();
    const { git, checkpointRef, head, runOrdinals } = input;
    if (head === undefined || runOrdinals.length === 0) return none;
    const now = yield* git(["rev-parse", "--verify", "HEAD^{commit}"]);
    if (now === head) return none;
    const folder = checkpointRef.slice(0, checkpointRef.lastIndexOf("/"));
    const refs = new Map(
      (yield* git(["for-each-ref", "--format=%(refname) %(objectname)", folder]))
        .split("\n")
        .map((line) => {
          const [name = "", commit = ""] = line.split(" ");
          return [name, commit] as const;
        }),
    );
    // Also the turns of an earlier rewind that left the files as they were. A number without the
    // second name can be only the baseline of the run after it.
    const later = [...refs.keys()].flatMap((name) => {
      const ordinal = Number(/\/(\d+)-end$/.exec(name)?.[1] ?? 0);
      return ordinal > runOrdinals[0]! ? [ordinal] : [];
    });
    const ordinals = [...new Set([...runOrdinals, ...later])].toSorted((a, b) => a - b);
    const turns: Array<readonly [from: string, to: string]> = [];
    const gaps: typeof turns = [];
    let before: string = checkpointRef;
    for (const ordinal of ordinals) {
      const end = CheckpointRef.make(`${folder}/${ordinal}`);
      // After a rewind, the next run's baseline takes the first name again.
      const to = refs.get(turnEndRef(end)) ?? refs.get(end);
      if (to === undefined) return none;
      // Without the snapshot of its start, what was done before it counts as the turn's.
      const start = refs.get(`${end}-start`) ?? before;
      gaps.push([before, start]);
      turns.push([start, to]);
      before = to;
    }
    const changed = (from: string, to: string) =>
      git([
        ..."-c diff.relative=false diff-tree -r -z --name-only --no-renames".split(" "),
        from,
        to,
        "--",
        ".",
      ]).pipe(Effect.map((paths) => paths.split("\0").filter(Boolean)));
    const byTurns = new Set((yield* Effect.forEach(turns, (turn) => changed(...turn))).flat());
    // An agent in the background works between two turns as well. What commits changed there does
    // not count, unless it was then changed once more. A snapshot's first parent is the commit that
    // the folder was on.
    for (const [from, to] of gaps) {
      if (from === to) continue;
      const byCommits = new Set(yield* changed(`${from}^`, `${to}^`));
      for (const path of yield* changed(`${to}^`, to)) byCommits.delete(path);
      for (const path of yield* changed(from, to)) if (!byCommits.has(path)) byTurns.add(path);
    }
    return new Set((yield* changed(head, now)).filter((path) => !byTurns.has(path)));
  },
  Effect.catch((cause) =>
    Effect.logWarning("Could not find what commits changed since the message", { cause }).pipe(
      Effect.as<ReadonlySet<string>>(new Set()),
    ),
  ),
);
