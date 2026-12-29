import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Whether the project this task starts its threads in was removed, so that every later run fails
 * too. A failed read is no proof of that. A task bound to a thread goes by its thread.
 */
export const projectWasRemoved = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  task: Pick<ScheduledTask, "projectId" | "threadId">,
) {
  if (task.threadId !== null) return false;
  const rows = yield* sql`
    SELECT 1 FROM projection_projects
    WHERE project_id = ${task.projectId} AND deleted_at IS NOT NULL
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.orElseSucceed(() => []),
  );
  return rows.length > 0;
});
