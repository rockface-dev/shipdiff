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
): Effect.fn.Return<
  {
    readonly threads: ReadonlyArray<ProjectThreadElsewhere>;
    readonly takenOverHere: ReadonlyArray<ThreadId>;
  },
  SqlError.SqlError
> {
  // A subagent shares its parent's root, so the root index finds them all in one read. One that
  // started while a captain took its parent over can still name the root from before, as the
  // deletion knows too.
  const family = yield* sql<
    Omit<ProjectThreadElsewhere, "takenOverTitle"> & {
      readonly parentId: ThreadId | null;
      readonly takenOverTitle: string | null;
      readonly archivedAt: string | null;
    }
  >`
    SELECT t.thread_id AS "threadId", t.project_id AS "projectId",
      COALESCE(project.title, t.project_id) AS "projectTitle",
      CASE WHEN json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        THEN json_extract(t.payload_json, '$.lineage.parentThreadId') END AS "parentId",
      CASE WHEN json_type(t.payload_json, '$.takenOver') = 'object'
        THEN json_extract(t.payload_json, '$.title') END AS "takenOverTitle",
      t.archived_at AS "archivedAt"
    FROM orchestration_v2_projection_threads AS t
    LEFT JOIN projection_projects AS project ON project.project_id = t.project_id
    WHERE CASE WHEN json_valid(t.payload_json)
        THEN json_extract(t.payload_json, '$.lineage.rootThreadId') END IN (
        WITH RECURSIVE roots(id) AS (
          SELECT CASE WHEN json_valid(member.payload_json)
            THEN json_extract(member.payload_json, '$.lineage.rootThreadId') END
          FROM orchestration_v2_projection_threads AS member
          WHERE member.project_id = ${projectId} AND member.deleted_at IS NULL
          UNION
          SELECT json_extract(moved.payload_json, '$.takenOver.lineage.rootThreadId')
          FROM roots CROSS JOIN orchestration_v2_projection_threads AS moved
          WHERE CASE WHEN json_valid(moved.payload_json)
            THEN json_extract(moved.payload_json, '$.lineage.rootThreadId') END = roots.id
        )
        SELECT id FROM roots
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
  const archived = new Set(
    family.filter((thread) => thread.archivedAt !== null).map((thread) => thread.threadId),
  );
  return {
    threads: family
      .filter((thread) => thread.projectId !== projectId && gone.has(thread.threadId))
      .map(({ parentId, archivedAt: _archivedAt, takenOverTitle, ...thread }) => ({
        ...thread,
        ...(takenOverTitle === null ? {} : { takenOverTitle }),
        ...(takenOverTitle !== null && parentId !== null && archived.has(parentId)
          ? { captainArchived: true as const }
          : {}),
      })),
    takenOverHere: family
      .filter(
        (thread) =>
          thread.projectId === projectId &&
          thread.parentId !== null &&
          thread.takenOverTitle !== null &&
          thread.archivedAt === null,
      )
      .map(({ threadId }) => threadId),
  };
});
