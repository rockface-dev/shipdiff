import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "../../rpc/atomRegistry";

const NEVER_SENT = new Set<string | undefined>([undefined, "queued", "rolled_back"]);

type QueueOfThread = { readonly projection: Pick<ThreadStructure, "runs" | "messages"> };

/** The thread's runs, and whether `runId` went to the agent when it left the queue. */
export function watchQueuedRun(thread: Atom.Atom<QueueOfThread | null>, runId: RunId) {
  let waitedForTurn = false;
  return {
    runs: Atom.make((get) => {
      const runs = get(thread)?.projection.runs ?? null;
      const run = runs?.find((candidate) => candidate.id === runId);
      if (run?.status === "queued") waitedForTurn = run.steerWhenReadyRunId !== undefined;
      return runs;
    }),
    wasSent: (): boolean => {
      const projection = appAtomRegistry.get(thread)?.projection;
      const run = projection?.runs.find((candidate) => candidate.id === runId);
      if (run?.status !== "cancelled") return !NEVER_SENT.has(run?.status);
      // "Send now" cancels the run like a removal does, and says so before it moves the message.
      return (
        // Into a running turn: the run keeps its place, which a removal clears.
        run.queuePosition != null ||
        // With the start of a turn: the run stops waiting for it, which a removal leaves as it was.
        (waitedForTurn && run.steerWhenReadyRunId === undefined) ||
        // While this page was away: the message is in another run by now.
        projection!.messages.some(
          (message) =>
            message.id === run.userMessageId && message.runId !== null && message.runId !== runId,
        )
      );
    },
  };
}
