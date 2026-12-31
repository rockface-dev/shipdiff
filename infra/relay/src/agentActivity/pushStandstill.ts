/**
 * On the span of a job that the queue brought after its ten minutes. It ends without a failure, so
 * nothing else tells it from a delivered one.
 */
export const JOB_EXPIRED = "relay.delivery.expired";

const QUEUED = `name in ("relay.apns_delivery_queue.enqueue_live_activity", "relay.apns_delivery_queue.enqueue_push_notification")`;
const TAKEN_UP = `name == "relay.apns_deliveries.process_signed_job"`;
const LATE = `tostring(['attributes.custom']['${JOB_EXPIRED}']) == "true"`;
// A younger job may still be on its way: batches wait for each other, and spans come with their end.
const ON_ITS_WAY = "3m";
// Numbers, because Axiom refuses to compare a time with one that is missing. 0 is "never".
const TIME = "unixtime_milliseconds_fromdatetime(_time)";

/**
 * 1 while the queue for Apple stands still, else the number of jobs that came too late, from three
 * on. A queue that stands still leaves no span and no failure. It shows in the times: the last job
 * that was queued is later than the last one that was taken up before it ran out.
 */
export const lostPushJobs = (dataset: string): string =>
  [
    `['${dataset}']`,
    `| where ${QUEUED} or ${TAKEN_UP}`,
    `| extend queued_at = iff(${QUEUED} and _time < ago(${ON_ITS_WAY}), ${TIME}, 0), taken_at = iff(${TAKEN_UP} and not(${LATE}), ${TIME}, 0)`,
    `| summarize last_queued = max(queued_at), last_taken = max(taken_at), late = countif(${TAKEN_UP} and ${LATE})`,
    `| project lost_jobs = iff(last_queued > last_taken, 1, iff(late >= 3, late, 0))`,
  ].join("\n");
