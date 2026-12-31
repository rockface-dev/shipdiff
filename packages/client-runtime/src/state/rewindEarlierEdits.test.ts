import { CheckpointScopeId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { mayKeepIgnoreFiles, mayLoseEarlierEdits } from "./rewindEarlierEdits.ts";

const startedAt = DateTime.makeUnsafe("2026-12-31T10:00:00.000Z");
const root = CheckpointScopeId.make("root");
const library = CheckpointScopeId.make("library");

const attempt = (ordinal: number) => RunAttemptId.make(`attempt-${ordinal}`);
const run = (ordinal: number, status: OrchestrationV2RunStatus = "completed", started = true) => ({
  ordinal,
  status,
  startedAt: started ? startedAt : null,
  activeAttemptId: attempt(ordinal),
});
const end = (
  ordinal: number,
  note: { startSaved?: true; stale?: true } = { startSaved: true },
) => ({
  scopeId: root,
  runId: RunId.make(`run-${ordinal}`),
  status: note.stale ? ("stale" as const) : ("ready" as const),
  ordinalWithinScope: ordinal,
  appRunOrdinal: ordinal,
  ...(note.startSaved ? { startSaved: true as const } : {}),
});
const scopes = [{ id: root }, { id: library, repositoryPath: "/worktrees/one/library" }];

describe("mayLoseEarlierEdits", () => {
  it.each([
    { name: "each message was kept", runs: [run(1), run(2)], ends: [end(1), end(2)], says: false },
    {
      name: "only the first counts",
      runs: [run(1), run(2)],
      ends: [end(1), end(2, {})],
      says: false,
    },
    {
      name: "the first was not kept",
      runs: [run(1), run(2)],
      ends: [end(1, {}), end(2)],
      says: true,
    },
    { name: "a crash left the first no end", runs: [run(1), run(2)], ends: [end(2)], says: true },
    {
      name: "the first never started",
      runs: [run(1, "failed", false), run(2)],
      ends: [end(2)],
      says: false,
    },
    {
      name: "one started unconfirmed",
      runs: [run(1, "failed", false)],
      ends: [end(1, {})],
      says: true,
    },
    {
      name: "one started unconfirmed and has no end",
      runs: [run(1, "failed", false), run(2)],
      ends: [end(2)],
      turns: [1],
      says: true,
    },
    {
      name: "one waits in the queue",
      runs: [run(1, "queued"), run(2)],
      ends: [end(2)],
      says: false,
    },
    {
      name: "an earlier rewind discarded one",
      runs: [run(1, "rolled_back"), run(2)],
      ends: [end(1, { stale: true }), end(2)],
      says: false,
    },
    { name: "no run is known", runs: [], ends: [end(1)], says: true },
    { name: "the first is not known", runs: [run(2)], ends: [end(2)], says: true },
  ])("$name: $says", ({ runs, ends, turns = [], says }) => {
    const providerTurns = turns.map((ordinal) => ({ runAttemptId: attempt(ordinal) }));
    const projection = { runs, providerTurns, checkpoints: ends, checkpointScopes: scopes };
    expect(mayLoseEarlierEdits(projection, 0, null)).toBe(says);
  });

  it("looks only at what goes", () => {
    const projection = {
      runs: [run(1), run(2)],
      providerTurns: [],
      checkpoints: [end(1, {}), end(2)],
      checkpointScopes: scopes,
    };
    expect(mayLoseEarlierEdits(projection, 0, null)).toBe(true);
    expect(mayLoseEarlierEdits(projection, 1, null)).toBe(false);
    expect(mayLoseEarlierEdits({ ...projection, runs: [run(1)] }, 1, null)).toBe(true);
  });

  it("counts a repository that the server takes back beside the project, and no submodule", () => {
    const says = (ordinal: number, runId: RunId | null, taskFolder: { root: string } | null) => {
      const inLibrary = { ...end(ordinal, {}), scopeId: library, runId };
      const checkpoints = [end(1), inLibrary, end(2)];
      const all = { runs: [run(1), run(2)], providerTurns: [], checkpointScopes: scopes };
      return mayLoseEarlierEdits({ ...all, checkpoints }, 1, taskFolder);
    };
    const task = { root: "/worktrees/one" };
    // To the snapshot from before the turn that goes, or to one that the turn before it left.
    expect(says(1, null, task)).toBe(true);
    expect(says(1, RunId.make("run-1"), task)).toBe(true);
    // With no snapshot from before it, the server leaves the repository as it is.
    expect(says(2, RunId.make("run-2"), task)).toBe(false);
    expect(says(1, null, null)).toBe(false);
  });
});

describe("mayKeepIgnoreFiles", () => {
  const at = (ordinalWithinScope: number, path: string, count?: number) => ({
    status: "ready" as const,
    ordinalWithinScope,
    files: [{ path, kind: "modified", additions: 1, deletions: 0 }],
    ...(count === undefined ? {} : { filesTotal: { count, additions: 1, deletions: 0 } }),
  });
  it.each([
    { name: "one that goes changed the folder's", checkpoints: [at(2, ".gitignore")], says: true },
    { name: "or one further down", checkpoints: [at(3, "apps/web/.gitignore")], says: true },
    { name: "only one that stays did", checkpoints: [at(1, ".gitignore")], says: false },
    { name: "none did", checkpoints: [at(2, "my.gitignore")], says: false },
    { name: "the list is cut short", checkpoints: [at(2, "a.txt", 300)], says: true },
    {
      name: "an earlier rewind discarded it",
      checkpoints: [{ ...at(2, ".gitignore"), status: "stale" as const }],
      says: false,
    },
    { name: "one that goes is not known", runs: [run(3)], checkpoints: [at(3, "a")], says: true },
  ])("$name: $says", ({ runs = [run(1), run(2), run(3)], checkpoints, says }) => {
    expect(mayKeepIgnoreFiles({ runs, checkpoints }, 1)).toBe(says);
  });
});
