import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectThreadElsewhere } from "@t3tools/contracts/projectThreadsElsewhere";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

/**
 * The threads in other projects that removing this one deletes: the subagents below its threads,
 * as `ProjectService.deleteNestedElsewhere` walks them. A side chat is a fork, not a subagent: one
 * that was moved away stays, with all below it. Clients ask, since a shell leaves idle subagents out.
 */
export const readThreadsElsewhere = Effect.fn("readThreadsElsewhere")(function* (
  sql: SqlClient.SqlClient,
  projectId: ProjectId,
): Effect.fn.Return<ReadonlyArray<ProjectThreadElsewhere>, SqlError.SqlError> {
  // A subagent shares its parent's root, so the root index finds them all in one read.
  const family = yield* sql<ProjectThreadElsewhere & { readonly parentId: ThreadId | null }>`
    SELECT t.thread_id AS "threadId", t.project_id AS "projectId",
      COALESCE(project.title, t.project_id) AS "projectTitle",
      CASE WHEN json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        THEN json_extract(t.payload_json, '$.lineage.parentThreadId') END AS "parentId"
    FROM orchestration_v2_projection_threads AS t
    LEFT JOIN projection_projects AS project ON project.project_id = t.project_id
    WHERE CASE WHEN json_valid(t.payload_json)
        THEN json_extract(t.payload_json, '$.lineage.rootThreadId') END IN (
        SELECT CASE WHEN json_valid(member.payload_json)
          THEN json_extract(member.payload_json, '$.lineage.rootThreadId') END
        FROM orchestration_v2_projection_threads AS member
        WHERE member.project_id = ${projectId} AND member.deleted_at IS NULL
      )
      AND t.deleted_at IS NULL
    ORDER BY "projectTitle", "projectId", "threadId"`.pipe(NodeSqliteClient.readOnly);
  const children = Map.groupBy(family, (thread) => thread.parentId);
  const gone = new Set(
    family.filter((thread) => thread.projectId === projectId).map((thread) => thread.threadId),
  );
  // A set hands out what is added while it is walked, and each only once.
  for (const threadId of gone)
    for (const child of children.get(threadId) ?? []) gone.add(child.threadId);
  return family
    .filter((thread) => thread.projectId !== projectId && gone.has(thread.threadId))
    .map(({ parentId: _parentId, ...thread }) => thread);
});
