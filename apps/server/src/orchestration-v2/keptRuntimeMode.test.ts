import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { keepRuntimeMode, makeKeptRuntimeModes } from "./keptRuntimeMode.ts";
import { BACKGROUND_WORK_REFUSALS } from "./UserFacingErrors.ts";

const thread = {
  creationSource: "web",
  runtimeMode: "full-access",
  lineage: { relationshipToParent: null },
} as unknown as OrchestrationV2AppThread;
const busy = { cause: BACKGROUND_WORK_REFUSALS.sessionChange };

it("keeps a stricter mode only for a refusal that ends with the work", () => {
  assert.equal(keepRuntimeMode(thread, "auto", busy)?.nextRuntimeMode, "auto");
  assert.isUndefined(keepRuntimeMode(thread, "auto", { cause: "Thread x is deleted." }));
  assert.isUndefined(keepRuntimeMode(thread, "auto", { cause: new Error("disk full") }));
});

it("keeps nothing for a thread the provider runs inside its parent's session", () => {
  const child = {
    ...thread,
    creationSource: "provider",
    lineage: { ...thread.lineage, relationshipToParent: "subagent" },
  } as OrchestrationV2AppThread;
  assert.isUndefined(keepRuntimeMode(child, "approval-required", busy));
});

it.effect("drops a kept mode that is wider than the thread's own, and sets nothing", () =>
  Effect.gen(function* () {
    const wider = {
      ...thread,
      id: ThreadId.make("strict-child"),
      runtimeMode: "approval-required",
      nextRuntimeMode: "auto",
      archivedAt: null,
      deletedAt: null,
    } as OrchestrationV2AppThread;
    const written: Array<unknown> = [];
    const kept = makeKeptRuntimeModes({
      projections: {
        findThread: () => Effect.succeed(wider),
        getThreadRecords: () => Effect.succeed({ runs: [] } as never),
        getMessagesById: () => Effect.succeed(new Map()),
      },
      write: (events) => Effect.sync(() => void written.push(...events.map((e) => e.payload))),
      set: (_threadId, mode) => Effect.die(`set to ${mode}`),
    });
    assert.isTrue(yield* kept.apply(wider.id));
    assert.lengthOf(written, 1);
    assert.include(written[0], { runtimeMode: "approval-required" });
    assert.notProperty(written[0], "nextRuntimeMode");
  }),
);
