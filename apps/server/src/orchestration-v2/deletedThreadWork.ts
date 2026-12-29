import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * A field of a thread's lineage as it was when the thread began. One that a captain took over counts
 * as its subagent from then on, but what it did before was no work of the captain's.
 */
export const startedLineage = (
  sql: SqlClient.SqlClient,
  row: string,
  field: "parentThreadId" | "relationshipToParent" | "sideChat",
) =>
  sql`json_extract(${sql(row)}.payload_json,
    CASE WHEN json_type(${sql(row)}.payload_json, '$.takenOver') = 'object'
      THEN ${`$.takenOver.lineage.${field}`} ELSE ${`$.lineage.${field}`} END)`;

/**
 * Deleted threads whose agent still worked after `since`: a restore to that time would undo work
 * nobody can see any more. Provider turns say so, because a deletion purges runs and tool calls.
 * Without `since`, every deleted thread that ever worked counts.
 */
export const deletedThreadsAtWorkSince = (
  sql: SqlClient.SqlClient,
  restoredThreadId: ThreadId,
  since: DateTime.Utc | undefined,
) => {
  // Both sides come from DateTime.formatIso, so the strings order like the times.
  const time = since === undefined ? "" : DateTime.formatIso(since);
  const threadLineage = (field: Parameters<typeof startedLineage>[2]) =>
    sql`CASE WHEN json_valid(thread.payload_json)
      THEN ${startedLineage(sql, "thread", field)} END`;
  // Walks up from the few threads that worked: looking for subagents from the top reads every thread.
  // CROSS JOIN keeps that order. The restored thread's own subagents did that thread's work, and a
  // refused restore tells people to delete side chats, which takes a side chat's subagents along.
  return sql`
    WITH RECURSIVE worked(thread_id) AS MATERIALIZED (
      SELECT other.thread_id
      FROM orchestration_v2_projection_threads AS other
      WHERE other.deleted_at > ${time}
        AND json_valid(other.payload_json)
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_turns AS turn
          WHERE turn.thread_id = other.thread_id
            AND COALESCE(turn.completed_at, other.deleted_at) > ${time}
        )
    ),
    ancestry(worked_id, thread_id) AS (
      SELECT thread_id, thread_id FROM worked
      UNION
      SELECT ancestry.worked_id, ${threadLineage("parentThreadId")}
      FROM ancestry
      CROSS JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = ancestry.thread_id
      WHERE ${threadLineage("relationshipToParent")} = 'subagent'
    )
    SELECT thread_id FROM worked
    EXCEPT
    SELECT ancestry.worked_id
    FROM ancestry
    CROSS JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = ancestry.thread_id
    WHERE thread.thread_id = ${restoredThreadId}
      OR (thread.deleted_at IS NOT NULL AND ${threadLineage("sideChat")} = 1)
  `;
};

const scopes = "orchestration_v2_projection_checkpoint_scopes";
const jsonField = (sql: SqlClient.SqlClient, row: string, name: string) =>
  sql`CASE WHEN json_valid(${sql(row)}.payload_json)
    THEN json_extract(${sql(row)}.payload_json, ${`$.${name}`}) END`;

/**
 * The payload that a run's checkpoint scope stores. A thread has one scope of its own, and each run
 * writes its folder anew, so the row also keeps the folders the thread has left, each with the
 * start of the first run elsewhere. Only the database knows them: an event never carries them.
 */
export const scopePayloadWithLeftFolders = (sql: SqlClient.SqlClient) => {
  const left = jsonField(sql, scopes, "leftFolders");
  const moved = sql`${jsonField(sql, scopes, "cwd")} <> json_extract(excluded.payload_json, '$.cwd')`;
  return sql`CASE WHEN ${moved} OR ${left} IS NOT NULL
    THEN json_set(excluded.payload_json, '$.leftFolders', json_patch(
      COALESCE(${left}, '{}'),
      CASE WHEN ${moved}
        THEN json_object(${jsonField(sql, scopes, "cwd")}, excluded.created_at) ELSE '{}' END
    ))
    ELSE excluded.payload_json END`;
};

/**
 * The left folders where a turn that began before the thread left was still at work after `since`.
 * One without an end counts until the thread left, so no folder is blocked for good.
 */
export const leftFoldersAtWorkSince = (
  sql: SqlClient.SqlClient,
  since: DateTime.Utc | undefined,
) => sql`
  SELECT scope.thread_id, folder.key AS cwd
  FROM ${sql(scopes)} AS scope, json_each(scope.payload_json, '$.leftFolders') AS folder
  WHERE EXISTS (
    SELECT 1 FROM orchestration_v2_projection_provider_turns AS turn
    WHERE turn.thread_id = scope.thread_id
      AND COALESCE(turn.started_at, '') < folder.value
      AND COALESCE(turn.completed_at, folder.value)
        > ${since === undefined ? "" : DateTime.formatIso(since)}
  )
`;

/**
 * For the clean-up after a deletion: the own scope of a thread that has left a folder, for another
 * project or another checkout. Only this row still says that the thread worked there. A tracked
 * repository's scope goes: it has no time, and would speak against a restore it has no part in.
 */
export const isScopeOfMovedThread = (sql: SqlClient.SqlClient) =>
  sql`(${jsonField(sql, scopes, "repositoryPath")} IS NULL
    AND (${jsonField(sql, scopes, "leftFolders")} IS NOT NULL OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_threads AS thread
      LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
      WHERE thread.thread_id = ${sql(scopes)}.thread_id
        AND ${jsonField(sql, scopes, "cwd")}
          <> COALESCE(${jsonField(sql, "thread", "worktreePath")}, project.workspace_root)
    )))`;
