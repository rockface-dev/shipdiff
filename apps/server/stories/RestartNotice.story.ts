import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  RESTART_GIVEN_UP_NOTICE,
  RESTART_GOES_ON_NOTICE,
} from "@t3tools/contracts/orchestrationV2";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

/** What the thread says about each of its turns that a restart reached. */
const says = (threadId: ThreadId, expected: ReadonlyArray<string>) =>
  Story.projection(threadId, (p) =>
    assert.deepEqual(
      p.turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : [])),
      expected,
    ),
  );

describe("Spec: what a thread says after a restart", () => {
  const story = Story.make({ name: "restart-notice", continueThreadsAfterServerUpdate: true });
  const off = Story.make({ name: "restart-notice-off", continueThreadsAfterServerUpdate: false });
  const cancelled = "Cancelled because the server restarted before the provider work completed.";

  it.effect("it goes on by itself, until it was cut too often", () => {
    const t1 = Thread.ref("notice-chain");
    const goesOn = (times: number) => Array.from({ length: times }, () => RESTART_GOES_ON_NOTICE);
    return story(
      Story.runningTurn(t1, "long job"),
      [1, 2, 3].flatMap((times) => [
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        says(t1, goesOn(times)),
        ...Story.turnStarts(t1),
      ]),
      Story.advance("8 minutes"),
      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled", "cancelled", "cancelled", "cancelled"]),
      says(t1, [...goesOn(3), RESTART_GIVEN_UP_NOTICE]),
    );
  });

  it.effect("it promises nothing when it does not go on", () => {
    const disabled = Thread.ref("notice-disabled");
    return off(
      Story.runningTurn(disabled, "long job"),
      Story.reconcile("startup"),
      says(disabled, [cancelled]),
    );
  });

  it.effect("it promises nothing after a Stop", () => {
    const t1 = Thread.ref("notice-stop");
    return story(
      Story.runningTurn(t1, "stop me"),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      says(t1, [cancelled]),
      Story.runs(t1, ["cancelled"]),
    );
  });

  it.effect("a finished turn whose background work was cut says it too", () => {
    const t1 = Thread.ref("notice-background");
    return story(
      Story.runningTurn(t1, "watch the build"),
      Story.emit(
        Provider.backgroundTasks(t1, [
          { taskId: "build", kind: "command", description: "build", awaited: true },
        ]),
      ),
      Story.emit(Provider.turnCompleted(t1)),
      Story.reconcile("startup"),
      says(t1, [RESTART_GOES_ON_NOTICE]),
      Story.turnStarts(t1, /build/),
      Story.runs(t1, ["completed", "running"]),
    );
  });
});
