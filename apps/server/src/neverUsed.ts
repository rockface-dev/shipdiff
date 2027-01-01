import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Whether nobody has used this server yet: it has no thread, or only the one that a start makes
 * for its folder, as that start left it. A deleted thread keeps its row, but not its messages and
 * runs, so the row alone counts as use; so do an archived thread and one from an older version.
 * When it cannot be read, the answer is no.
 */
export const neverUsed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* sql<{ readonly untouched: number }>`
    SELECT deleted_at IS NULL
      AND archived_at IS NULL
      AND json_extract(payload_json, '$.createdBy') IS 'system'
      AND json_extract(payload_json, '$.creationSource') IS 'server'
      AND json_extract(payload_json, '$.historyOrigin') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages m WHERE m.thread_id = t.thread_id)
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id)
      AS untouched
    FROM orchestration_v2_projection_threads t
    LIMIT 2
  `;
  return threads.length === 0 || (threads.length === 1 && threads[0]?.untouched === 1);
}).pipe(Effect.orElseSucceed(() => false));
