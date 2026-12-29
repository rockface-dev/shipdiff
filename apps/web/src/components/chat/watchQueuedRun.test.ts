import { makeQueuedRunEditStore } from "@t3tools/client-runtime/queued-run-edit";
import { applyOrchestrationV2ProjectionEvent } from "@t3tools/client-runtime/state/orchestration-v2-projection";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { expect, it } from "vite-plus/test";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { watchQueuedRun } from "./watchQueuedRun";

const threadId = ThreadId.make("thread");
const runId = RunId.make("queued");
const waiting = { id: runId, status: "queued", queuePosition: 2000, userMessageId: "message" };
const event = (type: OrchestrationV2DomainEvent["type"], payload: unknown) =>
  ({ type, threadId, occurredAt: null, payload }) as unknown as OrchestrationV2DomainEvent;
const parked = event("run.updated", { ...waiting, steerWhenReadyRunId: "turn" });
/** What the server writes when a queued run is cancelled, in its order: the run is told first. */
const cancelled = (run: object, messageRunId: string = runId) => [
  event("run.updated", { ...waiting, ...run, status: "cancelled" }),
  event("run-attempt.updated", { id: "attempt", runId, status: "cancelled" }),
  event("node.updated", { id: "node", runId, status: "cancelled" }),
  ...(messageRunId === runId
    ? []
    : [event("message.updated", { id: "message", runId: messageRunId, role: "user" })]),
];
const joined = cancelled({ queuePosition: null }, "turn");

it.each([
  { what: "sent into a running turn", updates: cancelled({}, "turn"), sent: true },
  { what: "sent with the start of a turn", updates: [parked, ...joined], sent: true },
  { what: "sent while the page was away", updates: [joined], sent: true },
  { what: "removed", updates: cancelled({ queuePosition: null }), sent: false },
  {
    what: "removed while it waited for a turn to start",
    updates: [parked, ...cancelled({ queuePosition: null, steerWhenReadyRunId: "turn" })],
    sent: false,
  },
])("knows at the first update that a message was $what", ({ updates, sent }) => {
  let projection = {
    thread: { id: threadId },
    runs: [waiting],
    messages: [{ id: "message", runId, role: "user" }],
    attempts: [],
    nodes: [],
    turnItems: [],
    visibleTurnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const thread = Atom.make({ projection }).pipe(Atom.keepAlive);
  const store = makeQueuedRunEditStore({ registry: appAtomRegistry, label: "test" });
  const queuedRun = watchQueuedRun(thread, runId);
  const answers: Array<boolean> = [];
  store.begin(
    "thread",
    { runId },
    { runs: queuedRun.runs, onRunLeftQueue: () => answers.push(queuedRun.wasSent()) },
  );

  // A page may take each event of a command as an update of its own.
  for (const update of updates) {
    for (const one of [update].flat()) {
      projection = applyOrchestrationV2ProjectionEvent(projection, one)!;
    }
    appAtomRegistry.set(thread, { projection });
    const left = projection.runs[0]?.status !== "queued";
    expect(answers).toEqual(left ? [sent] : []);
  }
});
