import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import type * as SqlClient from "effect/sql/SqlClient";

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
  const threadLineage = (field: string) =>
    sql`CASE WHEN json_valid(thread.payload_json)
      THEN json_extract(thread.payload_json, ${`$.lineage.${field}`}) END`;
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
