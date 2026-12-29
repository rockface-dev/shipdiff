import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ProjectReadFileError,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
} from "@t3tools/contracts/project";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  type AtomCommandResult,
  executeAtomQuery,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "./runtime.ts";

interface PlanFile {
  readonly environmentId: EnvironmentId;
  readonly input: ProjectWriteFileInput;
}

/** How an app reads and writes a project's files. */
interface PlanFileAccess<A, E, R> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly readFile: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: ProjectReadFileInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<ProjectReadFileResult, R>>;
  readonly writeFile: (file: PlanFile) => Promise<AtomCommandResult<A, E>>;
}

/** A file at the plan's path. Unless it holds the plan already, only the person may give it up. */
export interface ExistingPlanFile {
  readonly _tag: "FileExists";
  readonly relativePath: string;
  /** Null when the file cannot be read as text, so a write cannot name what it replaces. */
  readonly revision: string | null;
}

const isReadFileError = Schema.is(ProjectReadFileError);

/**
 * The path that a read resolves to the file a write would replace. Reads take `~/`, absolute and
 * drive paths from the whole host, writes only from the workspace. Null for an absolute path, which
 * no write takes.
 */
function pathToLookAt(cwd: string, relativePath: string): string | null {
  if (relativePath.startsWith("/")) return null;
  if (!isWindowsAbsolutePath(cwd)) return `./${relativePath}`;
  if (relativePath.startsWith("\\") || isWindowsAbsolutePath(relativePath)) return null;
  // `C:note.md` is a file in the workspace, and `./C:note.md` is not that file.
  return relativePath.startsWith("~") ? `./${relativePath}` : relativePath;
}

async function findExistingFile<R>(
  { registry, readFile }: Pick<PlanFileAccess<never, never, R>, "registry" | "readFile">,
  { environmentId, input }: PlanFile,
) {
  const { cwd, relativePath } = input;
  const lookAt = pathToLookAt(cwd, relativePath);
  if (lookAt === null) return null;
  const existing = (revision: string | null): ExistingPlanFile => ({
    _tag: "FileExists",
    relativePath,
    revision,
  });
  const read = await executeAtomQuery(
    registry,
    readFile({
      environmentId,
      input: { cwd, relativePath: lookAt, allowMissing: true },
    }),
    {
      label: "Look for a file at the plan's path",
      reportFailure: false,
      refresh: true,
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (read._tag === "Success") {
    const { contents, exists, readOnly, truncated } = read.value;
    // A link out of the workspace: the write is refused, so there is nothing to ask.
    if (exists === false || readOnly) return null;
    return existing(truncated ? null : fileContentRevision(contents));
  }
  // Callers pass over an interrupted command, but nobody stopped this one: its time ran out.
  if (isAtomCommandInterrupted(read)) return AsyncResult.failure(Cause.fail(null));
  const error = squashAtomCommandFailure(read);
  if (!isReadFileError(error)) return read;
  switch (error.failure) {
    case "path_not_file":
    case "workspace_path_outside_root":
    case "resolved_path_outside_root":
      // The write would be refused too.
      return read;
  }
  return existing(null);
}

/** The file can change after it was read, and then it holds a text nobody was asked about. */
function writeOver<A, E, R>(
  { writeFile }: PlanFileAccess<A, E, R>,
  file: PlanFile,
  existing: ExistingPlanFile | null,
) {
  const ifRevisions = existing?.revision ? { ifRevisions: [existing.revision] } : {};
  return writeFile({ ...file, input: { ...file.input, ...ifRevisions } });
}

/**
 * Writes the plan where no other text is lost by it. Otherwise returns the file that is there, and
 * writes only when called again with that file as `replaces`.
 */
export async function savePlanFile<A, E, R>(
  access: PlanFileAccess<A, E, R>,
  file: PlanFile,
  replaces?: ExistingPlanFile,
) {
  if (replaces) return writeOver(access, file, replaces);
  const found = await findExistingFile(access, file);
  const own = fileContentRevision(file.input.contents);
  if (found && (found._tag !== "FileExists" || found.revision !== own)) return found;
  return writeOver(access, file, found);
}

/** `savePlanFile` for a window that waits for the answer. Null when the person keeps the file. */
export async function savePlanFileAsking<A, E, R>(
  access: PlanFileAccess<A, E, R>,
  file: PlanFile,
  mayReplace: () => Promise<boolean>,
) {
  const result = await savePlanFile(access, file);
  if (result._tag !== "FileExists") return result;
  return (await mayReplace()) ? writeOver(access, file, result) : null;
}
