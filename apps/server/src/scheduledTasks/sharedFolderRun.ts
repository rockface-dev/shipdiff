import type { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { encodePendingRequest, encodePendingTask } from "./webhookDedupe.ts";
import type { WebhookRequest } from "./webhookTemplate.ts";

const SKIPPED_RUN = "Skipped a run because the one before it was still working in the same folder.";
const WAITING_DELIVERY = "Waits for the run before it.";

/** This webhook cannot start yet: a run of its task works, starts, or came before it. */
export class WebhookDeliveryWaits extends Schema.TaggedError<WebhookDeliveryWaits>()(
  "WebhookDeliveryWaits",
  {},
) {}

type Threads = ThreadManagementService.ThreadManagementService["Service"];

/**
 * Whether the next run of this task would get the folder that its last run has. `strategy` is
 * where the next run goes; a new worktree is never shared. The last run is judged by its thread,
 * because the task can have been changed since.
 */
export const sharesLastRunFolder = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threads: Pick<Threads, "getThreadShell">,
  task: Pick<ScheduledTask, "id" | "projectId">,
  strategy: ScheduledTask["workspaceStrategy"],
) {
  if (strategy.type === "worktree") return false;
  const [row] = yield* sql<{
    readonly thread_id: Parameters<typeof threads.getThreadShell>[0] | null;
  }>`
    SELECT pending_outcome_thread_id AS thread_id FROM scheduled_tasks WHERE task_id = ${task.id}
  `.pipe(NodeSqliteClient.readOnly);
  if (row === undefined || row.thread_id === null) return false;
  const last = yield* threads.getThreadShell(row.thread_id);
  if (last === null || last.deletedAt !== null) return false;
  if (strategy.type === "root") {
    return last.worktreePath === null && last.projectId === task.projectId;
  }
  return (
    last.worktreePath !== null &&
    normalizeProjectPathForComparison(last.worktreePath) ===
      normalizeProjectPathForComparison(strategy.worktreePath)
  );
});

/** Says on the task that a run was left out. The next run that starts clears it. */
export const noteSkippedRun = (sql: SqlClient.SqlClient, task: ScheduledTask) => sql`
  UPDATE scheduled_tasks SET last_run_error = ${SKIPPED_RUN}
  WHERE task_id = ${task.id} AND last_run_at = ${task.lastRunAt} AND last_run_status = 'succeeded'
`;

/**
 * Ends when the agents that a run left in the background have ended, and the turn they wake: they
 * write in the run's folder too. Only for a task whose runs each get a thread, because a bound one
 * looks for them itself. A pull request watch writes nothing and can stay open for days.
 */
export const backgroundAgentsEnded = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threads: Pick<Threads, "getThreadShell" | "getThreadEventSequence" | "streamStoredEventsFrom">,
  run: {
    readonly taskId: ScheduledTask["id"];
    readonly messageId: MessageId;
    readonly threadId: ThreadId;
  },
) {
  let waited = false;
  while (true) {
    const own = yield* sql`
      SELECT 1 FROM scheduled_tasks WHERE task_id = ${run.taskId} AND thread_id IS NULL
        AND pending_outcome_message_id = ${run.messageId}
    `.pipe(NodeSqliteClient.readOnly);
    if (own.length === 0) return;
    const afterSequence = yield* threads.getThreadEventSequence(run.threadId);
    const shell = yield* threads.getThreadShell(run.threadId);
    if (shell === null || shell.deletedAt !== null) return;
    // A turn that works hides the agents beside it.
    const works =
      shell.activeRunId === null
        ? backgroundWorkHoldsCompletion(
            (shell.pendingBackgroundTasks ?? []).filter((task) => !isPullRequestWatchTask(task)),
          )
        : waited || shell.latestRunBackgroundWake === true;
    if (!works) return;
    waited = true;
    yield* threads
      .streamStoredEventsFrom({ threadId: run.threadId, afterSequence, lifecycleOnly: true })
      .pipe(Stream.runHead);
  }
});

/** Whether deliveries that came before this one wait, or were cut off by a stop of the server. */
export const deliveriesWait = (
  sql: SqlClient.SqlClient,
  taskId: ScheduledTask["id"],
  deliveryId: string,
) =>
  // The worker sends the stored ones in order, so one that is stored is the first itself.
  sql`
    SELECT 1 FROM scheduled_task_webhook_pending
    WHERE task_id = ${taskId} AND state IN ('dispatching', 'running') AND NOT EXISTS (
      SELECT 1 FROM scheduled_task_webhook_pending WHERE delivery_id = ${deliveryId}
    ) LIMIT 1
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows.length > 0),
  );

/** Says on a delivery why it has not started. */
export const noteWaitingDelivery = (sql: SqlClient.SqlClient, deliveryId: string) =>
  sql`
  UPDATE scheduled_task_webhook_deliveries SET error = ${WAITING_DELIVERY}
  WHERE delivery_id = ${deliveryId}
`.pipe(Effect.asVoid);

/**
 * Keeps an accepted delivery as a coalescing window that has already closed. The worker for those
 * windows sends them in order, also after a restart, and they count for the task's queue limit.
 */
export const keepDelivery = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  task: ScheduledTask,
  request: WebhookRequest,
  deliveryId: string,
  now: number,
) {
  const taskJson = yield* encodePendingTask(task);
  const requestJson = yield* encodePendingRequest({
    method: request.method,
    path: request.path,
    query: request.query,
    headers: request.headers,
    bodyText: request.bodyText,
  });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        INSERT INTO scheduled_task_webhook_pending
          (delivery_id, task_id, coalesce_key, due_at, state, task_json, request_json, delivery_ids_json)
        VALUES (${deliveryId}, ${task.id}, ${deliveryId}, ${now}, 'dispatching', ${taskJson},
          ${requestJson}, json_array(${deliveryId}))
      `;
      yield* noteWaitingDelivery(sql, deliveryId);
    }),
  );
});
