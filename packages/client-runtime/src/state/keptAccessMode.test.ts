import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { expect, it } from "vite-plus/test";

import {
  changesRuntimeMode,
  chosenRuntimeMode,
  goalReachesTurn,
  isRuntimeModeAhead,
  labelRuntimeModeAhead,
} from "./keptAccessMode.ts";
import { deriveThreadQueueWorkflowState, threadCanSteer } from "./threadWorkflows.ts";

const options: ReadonlyArray<{ mode: RuntimeMode; label: string }> = [
  { mode: "approval-required", label: "Supervised" },
  { mode: "full-access", label: "Full access" },
];

it("shows the mode kept for the next message, and that the thread does not have it yet", () => {
  const thread = { runtimeMode: "full-access", nextRuntimeMode: "approval-required" } as const;
  const shown = chosenRuntimeMode(thread);
  expect(shown).toBe("approval-required");
  expect(isRuntimeModeAhead(thread, shown)).toBe(true);
  expect(labelRuntimeModeAhead(options, shown, thread, null).map(({ label }) => label)).toEqual([
    "Supervised from your next message",
    "Full access",
  ]);
});

it.each([
  { kept: undefined, why: "the server has no choice" },
  { kept: "auto-accept-edits", why: "the server has another one" },
  // A wider pick made in between can still arrive after the row that shows this one.
  { kept: "approval-required", why: "a pick of the same mode is still under way" },
] as const)("promises nothing for the next message while $why", ({ kept }) => {
  const thread = { runtimeMode: "full-access", nextRuntimeMode: kept } as const;
  const held = "approval-required";
  expect(isRuntimeModeAhead(thread, held)).toBe(true);
  expect(labelRuntimeModeAhead(options, held, thread, held).map(({ label }) => label)).toEqual([
    "Supervised, not saved yet",
    "Full access",
  ]);
});

it.each([
  { thread: { runtimeMode: "approval-required" }, shown: "approval-required" },
  // A wider mode on its way is given up when it is refused; it is no promise.
  { thread: { runtimeMode: "auto" }, shown: "full-access" },
  { thread: undefined, shown: "approval-required" },
] as const)("says nothing of $shown on $thread.runtimeMode", ({ thread, shown }) => {
  expect(isRuntimeModeAhead(thread, shown)).toBe(false);
});

it("sets a captured mode beside a kept one only where that is stricter", () => {
  const kept = { runtimeMode: "full-access", nextRuntimeMode: "auto-accept-edits" } as const;
  expect(changesRuntimeMode(kept, "full-access")).toBe(false);
  expect(changesRuntimeMode(kept, "auto")).toBe(false);
  expect(changesRuntimeMode(kept, "auto-accept-edits")).toBe(false);
  expect(changesRuntimeMode(kept, "approval-required")).toBe(true);
  expect(changesRuntimeMode({ runtimeMode: "auto" }, "full-access")).toBe(true);
  expect(changesRuntimeMode({ runtimeMode: "auto" }, "auto")).toBe(false);
});

it.each([
  { nextRuntimeMode: undefined, steers: true },
  { nextRuntimeMode: "approval-required", steers: false },
] as const)("offers to steer the running turn: $steers", ({ nextRuntimeMode, steers }) => {
  const projection = {
    thread: { id: "thread", activeProviderThreadId: "provider-thread", nextRuntimeMode },
    runs: [
      {
        id: "active",
        ordinal: 1,
        status: "running",
        userMessageId: "first",
        activeAttemptId: "attempt",
        providerThreadId: "provider-thread",
      },
      { id: "queued", ordinal: 2, status: "queued", userMessageId: "second" },
    ],
    messages: [
      { id: "first", text: "First" },
      { id: "second", text: "Second", attachments: [] },
    ],
    providerThreads: [
      { id: "provider-thread", appThreadId: "thread", providerSessionId: "session" },
    ],
    providerSessions: [
      {
        id: "session",
        status: "running",
        capabilities: { turns: { supportsActiveSteering: true } },
      },
    ],
    providerTurns: [{ runAttemptId: "attempt", status: "running" }],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const input = { compactCommandIsActive: false, compactionRunning: false };
  const activeRunId = projection.runs[0]!.id;
  // The composer of the web and desktop app, then "Send now" everywhere and the phones' composers.
  expect(threadCanSteer(projection, { ...input, activeRunId })).toBe(steers);
  expect(deriveThreadQueueWorkflowState(projection).canPromoteToSteer).toBe(steers);
});

it.each([
  { text: "/goal clear", nextRuntimeMode: "approval-required", reaches: true },
  { text: "/goal ship it", nextRuntimeMode: "approval-required", reaches: true },
  { text: "/goal pause", nextRuntimeMode: "approval-required", reaches: true },
  { text: "clear the goal", nextRuntimeMode: "approval-required", reaches: false },
  { text: "/goal clear", nextRuntimeMode: undefined, reaches: false },
] as const)("$text beside $nextRuntimeMode goes to the running turn: $reaches", (sent) => {
  expect(goalReachesTurn({ nextRuntimeMode: sent.nextRuntimeMode }, sent.text)).toBe(sent.reaches);
});
