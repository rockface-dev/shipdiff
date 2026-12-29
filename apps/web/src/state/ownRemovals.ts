import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";

const COMMAND =
  /^environment-data:commands:(?:thread:(?:archive|unarchive|delete)|project:delete)$/;

const removed = new Set<string>();
const keyOf = (environmentId: EnvironmentId, id: string) => `${environmentId}:${id}`;

/** Remembers which threads and projects this window itself archived or deleted. */
export function noteOwnRemoval(
  label: string,
  target: unknown,
  run: Promise<AtomCommandResult<unknown, unknown>>,
): void {
  if (!COMMAND.test(label)) return;
  const { environmentId, input } = target as {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId } | { readonly projectId: ProjectId };
  };
  const key = keyOf(environmentId, "threadId" in input ? input.threadId : input.projectId);
  const forget = () => void removed.delete(key);
  if (label.endsWith(":unarchive")) return forget();
  removed.add(key);
  void run.then((result) => (result._tag === "Failure" ? forget() : undefined), forget);
}

/** Whether this window removed one of `ids`: a thread, or what it went away with. */
export function removedByThisWindow(
  environmentId: EnvironmentId,
  ids: ReadonlyArray<string | null | undefined>,
): boolean {
  return ids.some((id) => id != null && removed.has(keyOf(environmentId, id)));
}
