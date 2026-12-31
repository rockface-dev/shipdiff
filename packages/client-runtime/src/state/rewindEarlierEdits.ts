import {
  repositoryRewindCheckpoint,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";

import { isRepositoryCheckpointScope } from "./threadRepositories.ts";

type Checkpoint = Pick<
  OrchestrationV2Checkpoint,
  "scopeId" | "runId" | "status" | "ordinalWithinScope" | "appRunOrdinal" | "startSaved"
>;
type Run = Pick<OrchestrationV2Run, "ordinal" | "status" | "startedAt" | "activeAttemptId">;

/** The app opens a long thread with only its last runs, and a message further up without its own. */
const lacksRunBefore = (
  runs: ReadonlyArray<Pick<Run, "ordinal">>,
  turnCount: number,
  before: number,
) =>
  runs.filter(({ ordinal }) => ordinal > turnCount && ordinal < before).length <
  before - turnCount - 1;

/**
 * Whether restoring files to before a message can also undo what the user did before it. The server
 * then has no copy of the folder as the message found it, and tells the user's files from the
 * turn's by their times: what both changed goes back further. Said too often rather than too
 * seldom: also when it is not known whether there is a copy, or what goes.
 */
export function mayLoseEarlierEdits(
  projection: {
    readonly runs: ReadonlyArray<Run>;
    readonly providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId">>;
    readonly checkpoints: ReadonlyArray<Checkpoint>;
    readonly checkpointScopes: ReadonlyArray<
      Pick<OrchestrationV2CheckpointScope, "id" | "repositoryPath">
    >;
  },
  /** The last run that stays. */
  turnCount: number,
  /** As the server finds it. Null when the thread is in none, undefined when that is not known. */
  taskFolder: Pick<TaskFolder, "root"> | null | undefined,
): boolean {
  const { runs, providerTurns, checkpoints } = projection;
  const repositories = projection.checkpointScopes.filter(isRepositoryCheckpointScope);
  const ends = checkpoints.filter(
    ({ scopeId, status }) => status !== "stale" && !repositories.some(({ id }) => id === scopeId),
  );
  const endOf = ({ ordinal }: Run) => ends.find((end) => end.appRunOrdinal === ordinal);
  // Only the first that started counts: what a later message found is what this one's turn left.
  const [first] = runs
    .filter(
      (run) =>
        run.ordinal > turnCount &&
        run.status !== "rolled_back" &&
        run.status !== "queued" &&
        (run.startedAt !== null ||
          endOf(run) !== undefined ||
          providerTurns.some(({ runAttemptId }) => runAttemptId === run.activeAttemptId)),
    )
    .sort((one, other) => one.ordinal - other.ordinal);
  if (first === undefined) return runs.every(({ ordinal }) => ordinal <= turnCount);
  if (lacksRunBefore(runs, turnCount, first.ordinal)) return true;
  if (endOf(first)?.startSaved !== true) return true;
  // The repositories of a task folder are never kept as a message finds them. Submodules go back
  // with the folder they are in.
  return (
    taskFolder !== null &&
    repositories.some(
      ({ id }) =>
        repositoryRewindCheckpoint(
          checkpoints.filter(({ scopeId }) => scopeId === id),
          turnCount,
        ) !== null,
    )
  );
}

/**
 * Whether a turn that goes changed a `.gitignore`: it stays when it hides something of the user's,
 * which nothing else would then keep. Also when not all that the turns changed is known.
 */
export function mayKeepIgnoreFiles(
  projection: {
    readonly runs: ReadonlyArray<Pick<Run, "ordinal">>;
    readonly checkpoints: ReadonlyArray<
      Pick<OrchestrationV2Checkpoint, "status" | "ordinalWithinScope" | "files" | "filesTotal">
    >;
  },
  /** The last run that stays. */
  turnCount: number,
): boolean {
  const { runs, checkpoints } = projection;
  const last = Math.max(turnCount + 1, ...runs.map(({ ordinal }) => ordinal));
  return (
    lacksRunBefore(runs, turnCount, last) ||
    checkpoints.some(
      ({ status, ordinalWithinScope, files, filesTotal }) =>
        status !== "stale" &&
        ordinalWithinScope > turnCount &&
        (files.length < (filesTotal?.count ?? 0) ||
          files.some(({ path }) => /(?:^|\/)\.gitignore$/i.test(path))),
    )
  );
}
