import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";

import type { OrchestrationEffectWorkerV2Shape } from "./EffectWorker.ts";

/** A turn that was cut more often than this in a row is given up. */
export const MAX_CONTINUATION_CHAIN = 3;
/** Threads that go on together after a restart; the others follow one per interval. */
const AT_ONCE = 3;
const INTERVAL_MS = 10_000;
const IDLE_POLL_MS = 30_000;
const GIB = 1024 ** 3;

/**
 * Which waiting restart jobs may be taken before their turn: "passed" ones start no agent, and
 * "memory-short" adds those that `mayGoWithShortMemory` names.
 */
export type RestartClaim = "passed" | "memory-short";

export type HostMemory = Effect.Effect<
  Pick<HostResourcesSnapshot, "availableMemoryBytes" | "totalMemoryBytes">
>;

/**
 * With short memory the next thread may go while fewer than three continued threads count as at
 * work. One with a thread below it that goes on or waits for that does not count: it may only wait
 * for it. A thread below a continued one goes first, so no parent holds back what it waits for.
 * A parent that works meanwhile is not counted either: one agent too many beats a standstill.
 */
const mayGoWithShortMemory = (sql: SqlClient.SqlClient, now: string) => sql`(
  WITH RECURSIVE
    at_work(thread_id) AS (
      -- The partial index needs all five statuses.
      SELECT thread_id FROM orchestration_v2_projection_runs
        INDEXED BY orchestration_v2_projection_runs_recovery_idx
      WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        AND status <> 'queued'
        AND json_extract(payload_json, '$.restartContinuationOfRunId') IS NOT NULL
    ),
    -- Every thread that goes on or waits for that, with itself and all threads above it. One whose
    -- next try is not due yet cannot be taken, so it is not first in line and holds nobody back.
    line(below, waits, thread_id) AS (
      SELECT thread_id, 0, thread_id FROM at_work
      UNION
      SELECT thread_id, status = 'pending' AND available_at <= ${now}, thread_id
      FROM orchestration_v2_effect_outbox
      WHERE effect_type = 'provider-runtime.continue' AND status IN ('pending', 'running')
      UNION
      SELECT line.below, line.waits, json_extract(child.payload_json, '$.lineage.parentThreadId')
      FROM line
      JOIN orchestration_v2_projection_threads AS child ON child.thread_id = line.thread_id
      WHERE json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        AND json_extract(child.payload_json, '$.lineage.parentThreadId') IS NOT NULL
    ),
    first_in_line(thread_id) AS (
      SELECT line.below FROM line JOIN at_work ON at_work.thread_id = line.thread_id
      WHERE line.waits = 1
    )
  SELECT (
      SELECT COUNT(*) FROM at_work
      WHERE thread_id NOT IN (SELECT thread_id FROM line WHERE below <> thread_id)
    ) < ${AT_ONCE}
    AND (
      candidate.thread_id IN (SELECT thread_id FROM first_in_line)
      OR NOT EXISTS (SELECT 1 FROM first_in_line)
    )
)`;

/** SQL on the outbox row `candidate`, a `provider-runtime.continue`. */
export const restartClaimable = (
  sql: SqlClient.SqlClient,
  claim: RestartClaim | undefined,
  now: string | undefined,
) =>
  claim === undefined || now === undefined
    ? sql`1 = 1`
    : sql`(
        json_extract(candidate.payload_json, '$.cause') = 'provider_exit'
        OR json_extract(candidate.payload_json, '$.processLossCount') > ${MAX_CONTINUATION_CHAIN}
        OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads AS thread
          WHERE thread.thread_id = candidate.thread_id
            AND (thread.archived_at IS NOT NULL OR thread.deleted_at IS NOT NULL)
        )
        OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items AS stop
          WHERE stop.thread_id = candidate.thread_id
            AND stop.run_id = json_extract(candidate.payload_json, '$.sourceRunId')
            AND stop.type = 'run_interrupt_request'
            AND stop.status = 'completed'
        )
        OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS source
          JOIN orchestration_v2_projection_runs AS later
            ON later.thread_id = source.thread_id AND later.run_id <> source.run_id
          WHERE source.run_id = json_extract(candidate.payload_json, '$.sourceRunId')
            AND later.status <> 'queued'
            AND NOT (
              later.status = 'cancelled'
              AND json_extract(later.payload_json, '$.startedAt') IS NULL
              AND json_extract(later.payload_json, '$.restartContinuationOfRunId') IS NULL
            )
            AND (
              later.completed_at IS NULL
              OR later.completed_at > source.completed_at
              OR (later.completed_at = source.completed_at AND later.ordinal > source.ordinal)
            )
        )
        OR ${claim === "passed" ? sql`1 = 0` : mayGoWithShortMemory(sql, now)}
      )`;

/**
 * Agents may use all but a quarter of the RAM, at most 4 GiB (agentScope.ts); one more needs 1 GiB
 * below that. A reading that fails, takes too long or says 0 never holds a thread back.
 */
const hasRoom = (memory: HostMemory | undefined) =>
  memory === undefined
    ? Effect.succeed(true)
    : memory.pipe(
        Effect.map(
          ({ availableMemoryBytes: available, totalMemoryBytes: total }) =>
            !(available > 0 && total > 0) || available >= Math.min(total / 4, 4 * GIB) + GIB,
        ),
        Effect.timeoutOption("5 seconds"),
        Effect.map(Option.getOrElse(() => true)),
        Effect.catchCause(() => Effect.succeed(true)),
      );

/**
 * Continues the threads a restart cut, one after another. It waits before it takes a job, so a
 * waiting job stays pending: it blocks nothing in its thread and outlives another restart.
 */
export const runRestartLane = Effect.fnUntraced(function* ({
  worker,
  scope,
  hostMemory,
}: {
  readonly worker: OrchestrationEffectWorkerV2Shape;
  readonly scope: Scope.Scope;
  readonly hostMemory: HostMemory | undefined;
}) {
  // Counts on for the server's life: from 0 again, later retries would pass by the memory check.
  let begun = 0;
  let lastAt = Number.NEGATIVE_INFINITY;
  let saidShort = false;

  // A job that hangs is left running: the next one waits for it no longer than for its own turn.
  const take = (count: number, restartClaim?: RestartClaim) =>
    Effect.forEach(
      Array.from({ length: count }),
      () =>
        worker.runOnce({ lane: "restarts", restartClaim }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Orchestration effect worker failed", cause).pipe(Effect.as(false)),
          ),
          Effect.forkIn(scope),
          Effect.flatMap(Fiber.join),
          Effect.timeoutOption(Duration.millis(INTERVAL_MS)),
          Effect.map(Option.getOrElse(() => true)),
        ),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((taken) => taken.filter(Boolean).length));

  while (true) {
    while ((yield* take(1, "passed")) > 0) yield* Effect.yieldNow;

    const next = yield* worker
      .nextClaimableAt({ lane: "restarts" })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to read the next restart continuation", cause).pipe(
            Effect.as(Option.none<DateTime.Utc>()),
          ),
        ),
      );
    const now = yield* Clock.currentTimeMillis;
    const untilNext = Option.match(next, {
      onNone: () => IDLE_POLL_MS,
      onSome: (at) => DateTime.toEpochMillis(at) - now,
    });
    const due = untilNext <= 0;
    const untilTurn = lastAt + INTERVAL_MS - now;
    if (due && (begun < AT_ONCE || untilTurn <= 0)) {
      const room = begun < AT_ONCE || (yield* hasRoom(hostMemory));
      const taken = yield* take(Math.max(1, AT_ONCE - begun), room ? undefined : "memory-short");
      if (taken > 0) {
        begun += taken;
        lastAt = yield* Clock.currentTimeMillis;
        saidShort = false;
        continue;
      }
      if (!room && !saidShort) {
        saidShort = true;
        yield* Effect.logInfo("orchestration-v2.restart-continuation.waits-for-memory");
      }
    }
    const waitMs = !due
      ? Math.min(untilNext, IDLE_POLL_MS)
      : begun < AT_ONCE
        ? 1_000
        : untilTurn > 0
          ? untilTurn
          : INTERVAL_MS;
    yield* Effect.raceFirst(
      worker.awaitWork("restarts"),
      Effect.sleep(Duration.millis(Math.max(1, waitMs))),
    );
  }
});
