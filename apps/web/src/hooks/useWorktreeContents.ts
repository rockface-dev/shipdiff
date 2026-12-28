import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LocalApi } from "@t3tools/contracts/ipc";
import {
  WORKTREE_COMMITS_COUNT_LIMIT,
  type ProjectWorktreeOnlyCommits,
} from "@t3tools/contracts/project";
import { type M, msg } from "gt-react";

import { filesystemEnvironment } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { vcsEnvironment } from "../state/vcs";

interface Files {
  readonly paths: ReadonlyArray<string>;
  readonly count: number;
  readonly more?: boolean;
  /** The list is known to lack something. */
  readonly incomplete?: boolean;
}

export interface WorktreeContents {
  readonly uncommitted: ReadonlyArray<Files>;
  readonly ignored: ReadonlyArray<Files>;
  /** Undefined for a checkout whose commits could not be read. */
  readonly commits: ReadonlyArray<ProjectWorktreeOnlyCommits | undefined>;
  /** The folder holds more than its checkouts, and nothing reads what lies beside them. */
  readonly besideUnchecked?: boolean;
}

const NAMES_SHOWN = 3;
// A file name can hold a line break, which would read as a line of the question.
const shownName = (path: string) =>
  path.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "\uFFFD").replace(/^.+(?=.{60}$)/u, "…");
const isEnvFile = (path: string) => /(^|[\\/])\.env[^\\/]*$/.test(path);

function filesLine(label: string, found: ReadonlyArray<Files>): string[] {
  const count = found.reduce((sum, files) => sum + files.count, 0);
  if (count === 0) return [];
  const paths = found.flatMap((files) => files.paths);
  const names = [...paths.filter(isEnvFile), ...paths.filter((path) => !isEnvFile(path))];
  const shown = names.slice(0, NAMES_SHOWN).map(shownName);
  if (count > shown.length) shown.push("…");
  const more = found.some((files) => files.more) ? "+" : "";
  return [`${label} ${count}${more} (${shown.join(", ")})`];
}

function commitsLine(label: string, counts: ReadonlyArray<number>, names: ReadonlyArray<string>) {
  const count = counts.reduce((sum, commits) => sum + commits, 0);
  if (count === 0) return [];
  const more = counts.some((commits) => commits >= WORKTREE_COMMITS_COUNT_LIMIT) ? "+" : "";
  const shown = names.slice(0, NAMES_SHOWN).map(shownName);
  if (names.length > shown.length) shown.push("…");
  return [`${label} ${count}${more}${shown.length === 0 ? "" : ` (${shown.join(", ")})`}`];
}

/** What deleting a worktree takes along, as lines for the question. None when it is clean. */
export async function worktreeContentLines(
  contents: Promise<WorktreeContents>,
  m: M,
  timeoutMs = 3_000,
): Promise<string[]> {
  const commitsUnchecked = m(
    msg("Could not check for commits that only this worktree has. They will be deleted too."),
  );
  const timeout = new Promise<null>((resolve) => setTimeout(resolve, timeoutMs, null));
  const found = await Promise.race([contents.catch(() => null), timeout]);
  if (found === null)
    return [
      m(msg("Could not check for uncommitted or ignored files. They will be deleted too.")),
      commitsUnchecked,
      "",
    ];
  const submodules = found.commits.flatMap((commits) => commits?.submodules ?? []);
  const lines = [
    ...commitsLine(
      m(msg("Commits on no branch that will be lost:")),
      found.commits.map((commits) => commits?.onNoBranch ?? 0),
      [],
    ),
    ...commitsLine(
      m(msg("Unpushed commits in submodules that will be deleted:")),
      submodules.map((submodule) => submodule.count),
      submodules.map((submodule) => submodule.name),
    ),
    ...(found.commits.includes(undefined) ? [commitsUnchecked] : []),
    ...filesLine(m(msg("Uncommitted changes that will be lost:")), found.uncommitted),
    ...filesLine(m(msg("Ignored files that will be deleted:")), found.ignored),
    ...(found.ignored.some((files) => files.incomplete)
      ? [m(msg("Could not check for all ignored files. They will be deleted too."))]
      : []),
    ...(found.besideUnchecked
      ? [m(msg("Files beside the repositories were not checked. They will be deleted too."))]
      : []),
  ];
  return lines.length === 0 ? [] : [...lines, ""];
}

/** "cancel" is also Escape and a closed window: whoever asked must then delete nothing. */
export async function askAboutWorktree(
  localApi: Pick<LocalApi, "dialogs">,
  question: string,
  m: M,
): Promise<"delete" | "keep" | "cancel"> {
  const answer: { value: "keep" | "cancel" } = { value: "cancel" };
  const confirmed = await localApi.dialogs.confirm(question, {
    variant: "destructive",
    confirmLabel: m(msg("Delete worktree")),
    alternative: {
      label: m(msg("Keep worktree")),
      onSelect: () => {
        answer.value = "keep";
      },
    },
  });
  return confirmed ? "delete" : answer.value;
}

export function useWorktreeContents() {
  const quiet = { reportFailure: false, refresh: true };
  const readStatus = useAtomCommand(vcsEnvironment.refreshLocalStatusForPicker, quiet);
  const readIgnored = useAtomQueryRunner(projectEnvironment.listIgnoredFiles, quiet);
  const readTaskFolder = useAtomQueryRunner(filesystemEnvironment.taskFolder, quiet);

  return (environmentId: EnvironmentId, worktreePath: string, m: M) => {
    const uncommitted = async (cwd: string): Promise<Files> => {
      const result = await readStatus({ environmentId, input: { cwd, omitResult: false } });
      const status =
        result._tag === "Success" && "workingTree" in result.value ? result.value : null;
      const paths = status?.workingTree.files.map((file) => file.path) ?? [];
      const count = status?.workingTree.fileCount ?? paths.length;
      if (!status?.isRepo || (status.hasWorkingTreeChanges && count === 0))
        throw new Error("The worktree has no readable status.");
      return { paths, count };
    };
    const ignored = async (cwd: string) => {
      const result = await readIgnored({ environmentId, input: { cwd, withCommits: true } });
      if (result._tag === "Failure") throw new Error("The ignored files could not be listed.");
      const { files, folders = [], truncated, commits } = result.value;
      const paths = [...folders, ...files.map((file) => file.path)];
      return {
        paths,
        count: paths.length,
        // A folder counts as one, whatever it holds.
        more: truncated || folders.length > 0,
        incomplete: result.value.folders === undefined,
        commits,
      };
    };
    const readAll = async (): Promise<WorktreeContents> => {
      const result = await readTaskFolder({ environmentId, input: { worktreePath } });
      if (result._tag === "Failure") throw new Error("The task folder could not be read.");
      // A task folder is deleted whole, with every checkout in it.
      const folder = result.value.taskFolder;
      const checkouts = folder ? folder.repositories.map((entry) => entry.worktreePath) : [];
      if (!folder || folder.projectIsWorktree) checkouts.unshift(worktreePath);
      const [status, listed] = await Promise.all([
        Promise.all(checkouts.map(uncommitted)),
        Promise.all(checkouts.map(ignored)),
      ]);
      return {
        uncommitted: status,
        ignored: listed,
        commits: listed.map((files) => files.commits),
        // A checkout at the top sees everything in the folder.
        besideUnchecked: folder !== null && !checkouts.includes(folder.root),
      };
    };
    return worktreeContentLines(readAll(), m);
  };
}
