import { assert, describe, it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: a restart while an approval waits", () => {
  const story = Story.make({
    name: "restart-asks-again",
    continueThreadsAfterServerUpdate: true,
  });

  it.effect("takes the turn up again, and the approval has to be given anew", () => {
    const t1 = Thread.ref("restart-approval");
    return story(
      Story.runningTurn(t1, "clean up the folder"),
      Story.emit(Provider.approvalRequest(t1, { id: "before" })),

      Story.reconcile("startup"),
      // Closed without a decision before the agent runs again.
      Story.projection(t1, (p) => {
        const before = p.runtimeRequests.find((request) => request.id === "before");
        assert.equal(before?.status, "expired");
        assert.equal(before?.responseCapability.type, "not_resumable");
        assert.isUndefined(before?.decision);
      }),
      Story.turnStarts(t1, /^Continue where you left off/),
      Story.runs(t1, ["cancelled", "running"]),

      Story.emit(Provider.approvalRequest(t1, { id: "after" })),
      Story.shell(t1, (shell) => assert.equal(shell.pendingRuntimeRequest?.kind, "command")),
      Story.projection(t1, (p) =>
        assert.deepEqual(
          Object.fromEntries(p.runtimeRequests.map(({ id, status }) => [id, status])),
          { before: "expired", after: "pending" },
        ),
      ),
    );
  });

  it.effect("still waits for the person when the turn had asked a question too", () => {
    const t1 = Thread.ref("restart-approval-and-question");
    return story(
      Story.runningTurn(t1, "clean up the folder"),
      Story.emit(Provider.approvalRequest(t1, { id: "approval" })),
      Story.emit(Provider.userInputRequest(t1, { id: "question" })),
      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled"]),
    );
  });
});
