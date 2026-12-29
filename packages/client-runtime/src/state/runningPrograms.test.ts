import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  agentProgramNames,
  archivedSideChats,
  listPrograms,
  readWithin,
  runningProgramNames,
} from "./runningPrograms.ts";

const terminal = (threadId: string, label: string, hasRunningSubprocess = true) =>
  ({ threadId, label, hasRunningSubprocess }) as TerminalSummary;

it("names what runs in the thread's own terminals", () => {
  const terminals = [
    terminal("thread", "vite\n--host"),
    terminal("thread", "Terminal 2", false),
    terminal("other", "node"),
  ];
  expect(runningProgramNames(terminals, "thread")).toEqual(["vite --host"]);
  expect(listPrograms(["a", "b", "c", "d", "e"])).toBe("a, b, c (+2)");
});

it("names what the agent left running, but no subagent and no pull request watch", () => {
  const pendingBackgroundTasks = [
    { kind: "command", taskId: "a", description: "Serve\nthe site" },
    { kind: "monitor", taskId: "b", command: "tail -f log" },
    { kind: "command", taskId: "c", description: "x".repeat(100) },
    { kind: "subagent", taskId: "d", description: "Review" },
    { kind: "monitor", taskId: "pull-request-watch:github.com/a/b#1", description: "PR #1" },
  ] as EnvironmentThreadShell["pendingBackgroundTasks"];
  expect(agentProgramNames({ pendingBackgroundTasks })).toEqual([
    "Serve the site",
    "tail -f log",
    `${"x".repeat(79)}…`,
  ]);
});

it("counts the side chats that an archive takes along, as the server does", () => {
  const here = EnvironmentId.make("here");
  const parent = ThreadId.make("parent");
  const shell = (id: string, over: object = {}, lineage: object = {}) =>
    ({
      environmentId: here,
      id,
      archivedAt: null,
      lineage: { parentThreadId: parent, sideChat: true, ...lineage },
      ...over,
    }) as EnvironmentThreadShell;
  const taken = archivedSideChats(here, parent, [
    shell("idle"),
    shell("working", { runtime: { status: "running" } }),
    shell("with subagents at work", { runningSubagentCount: 1 }),
    shell("archived before", { archivedAt: "2026-01-01T00:00:00.000Z" }),
    shell("on another computer", { environmentId: EnvironmentId.make("there") }),
    shell("subagent", {}, { sideChat: undefined, relationshipToParent: "subagent" }),
    shell("side chat of a side chat", {}, { parentThreadId: ThreadId.make("idle") }),
  ]);
  expect(taken.map(({ id }) => id)).toEqual(["idle", "working"]);
});

it("waits for a feed's first value, and no longer than asked", async () => {
  const registry = AtomRegistry.make();
  const feed = Atom.make<AsyncResult.AsyncResult<string>>(AsyncResult.initial(true));
  expect(await readWithin(registry, feed, 5)).toBeNull();
  const waiting = readWithin(registry, feed, 5_000);
  registry.set(feed, AsyncResult.success("now"));
  expect(await waiting).toBe("now");
  // Already there: the answer comes from within the subscription itself.
  const held = registry.mount(feed);
  registry.set(feed, AsyncResult.success("before"));
  expect(await readWithin(registry, feed, 5_000)).toBe("before");
  held();
});
