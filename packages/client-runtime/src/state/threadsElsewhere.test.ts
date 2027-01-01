import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectThreadElsewhere } from "@t3tools/contracts/projectThreadsElsewhere";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { planProjectRemoval } from "./projectRemoval.ts";
import {
  type ProjectThreadsElsewhere,
  readThreadsElsewhere,
  threadRefsElsewhere,
} from "./threadsElsewhere.ts";

const environmentId = EnvironmentId.make("here");
const [A, B, C] = ["a", "b", "c"].map((id) => ProjectId.make(id)) as [
  ProjectId,
  ProjectId,
  ProjectId,
];

const child = (
  id: string,
  projectId: ProjectId,
  over: Partial<ProjectThreadElsewhere> = {},
): ProjectThreadElsewhere => ({
  threadId: ThreadId.make(id),
  projectId,
  projectTitle: projectId.toUpperCase(),
  ...over,
});

/** A server on which deleted threads take their worktrees along in these projects. */
function serverThatDeletes(
  projectIds: ReadonlyArray<ProjectId>,
  capabilities: Record<string, boolean> = { projectThreadsElsewhere: true },
) {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeOnDelete: false },
    projectSettingsOverrides: Object.fromEntries(
      projectIds.map((projectId) => [
        projectId,
        {
          worktreeCleanup: {
            mode: "custom",
            rules: {
              ...DEFAULT_SERVER_SETTINGS.storageCleanup,
              worktreeKeepWhen: "tracked-changes",
              worktreeOnDelete: true,
            },
          },
        },
      ]),
    ),
  };
  const config = { settings, environment: { capabilities } } as unknown as ServerConfig;
  return new Map([[environmentId, config]]);
}

function ask(
  threads: ProjectThreadsElsewhere["threads"],
  options: {
    readonly removed?: ReadonlyArray<ProjectId>;
    /** Another checkout of the same project, which stays. */
    readonly staying?: { readonly id: ProjectId; readonly environmentId: EnvironmentId };
    readonly serverConfigs?: ReadonlyMap<EnvironmentId, ServerConfig>;
  } = {},
) {
  const members = (options.removed ?? [A]).map((id) => ({
    id,
    environmentId,
    title: id.toUpperCase(),
    workspaceRoot: `/srv/person/${id}`,
  }));
  const plan = planProjectRemoval({
    members,
    groupMemberCount: members.length + (options.staying ? 1 : 0),
    hasOtherMembers: false,
    checkouts: options.staying ? [...members, options.staying] : members,
    displayName: "A",
    threads: [],
    snapshotSequence: () => 7,
    serverConfigs: options.serverConfigs ?? serverThatDeletes([]),
    elsewhere: members.map(({ id }) => ({ environmentId, projectId: id, threads })),
  });
  return {
    lines: plan.confirmationMessage.split("\n"),
    sent: plan.confirmedThreads({ environmentId, id: A }),
  };
}

const ONLY_ENTRIES = "This removes only the project entries, not the files on disk.";
const OTHERS_UNAFFECTED = "Other entries in this grouped project are unaffected.";
const EDITED_KEPT =
  "Worktrees with edited tracked files are kept. Untracked and ignored files are deleted, including .env.";

it("says how many threads go in which other projects, and sends which ones it counted", () => {
  const { lines, sent } = ask([child("1", B), child("2", B), child("3", C)]);
  expect(lines).toContain(
    "Threads its agents started in other projects will be deleted too: 3 (B, C)",
  );
  expect(lines).toContain(ONLY_ENTRIES);
  expect(sent).toMatchObject({ expectedThreadIdsElsewhere: ["1", "2", "3"] });
});

it("adds nothing when none go", () => {
  const { lines, sent } = ask([]);
  expect(lines.join("\n")).not.toContain("other projects");
  expect(lines).toContain(ONLY_ENTRIES);
  expect(sent).toMatchObject({ expectedThreadIdsElsewhere: [] });
});

it("says what the other project's rule does to their worktrees, though the removed one's is off", () => {
  const serverConfigs = serverThatDeletes([B]);
  const { lines } = ask([child("1", B)], { serverConfigs });
  expect(lines).toContain(`Unused worktrees of its threads in B are deleted. ${EDITED_KEPT}`);
  expect(lines).not.toContain(ONLY_ENTRIES);
});

it("says nothing about files where the other project keeps them", () => {
  const { lines } = ask([child("2", C)], { serverConfigs: serverThatDeletes([B]) });
  expect(lines.join("\n")).not.toContain("orktrees");
  expect(lines).toContain(ONLY_ENTRIES);
});

it("does not count a thread again whose own project is removed as well", () => {
  const { lines } = ask([child("1", B), child("2", C)], { removed: [A, B] });
  expect(lines).toContain(
    "Threads its agents started in other projects will be deleted too: 1 (C)",
  );
});

it("keeps a title on one line, and calls the project for threads without one by its name", () => {
  const { lines } = ask([
    child("1", B, { projectTitle: "two\nlines" }),
    child("2", C, { projectTitle: "No project" }),
  ]);
  expect(lines.some((line) => line.endsWith("2 (two lines, No project)"))).toBe(true);
});

it.each([
  {
    threads: "no-answer",
    line: "Could not check whether its agents started threads in other projects. Those would be deleted too.",
  },
  {
    threads: "cannot-say",
    line: "Threads in other projects may be deleted too. The server's version cannot say which.",
  },
] as const)("on $threads says so, promises nothing and lets the removal go on", (it) => {
  const { lines, sent } = ask(it.threads);
  expect(lines).toContain(it.line);
  expect(lines).not.toContain(ONLY_ENTRIES);
  expect(sent).not.toHaveProperty("expectedThreadIdsElsewhere");

  const staying = { id: B, environmentId };
  expect(ask(it.threads, { staying }).lines).not.toContain(OTHERS_UNAFFECTED);
});

it("calls the other checkouts unaffected only when none of them loses a thread", () => {
  const staying = { id: B, environmentId };
  expect(ask([child("1", C)], { staying }).lines).toContain(OTHERS_UNAFFECTED);
  expect(ask([child("1", B)], { staying }).lines).not.toContain(OTHERS_UNAFFECTED);
  const sameIdElsewhere = { id: B, environmentId: EnvironmentId.make("there") };
  expect(ask([child("1", B)], { staying: sameIdElsewhere }).lines).toContain(OTHERS_UNAFFECTED);
});

const member = { id: A, environmentId };

it("asks each server that can answer, and says which one cannot", async () => {
  const read = vi.fn(async () => AsyncResult.success({ threads: [child("1", B)] }));
  const answer = await readThreadsElsewhere([member], serverThatDeletes([]), read);
  expect(answer).toEqual([{ environmentId, projectId: A, threads: [child("1", B)] }]);
  expect(threadRefsElsewhere(answer)).toEqual([{ environmentId, threadId: "1" }]);

  read.mockClear();
  const old = EnvironmentId.make("old");
  const servers = new Map([
    ...serverThatDeletes([]),
    [old, serverThatDeletes([], {}).get(environmentId)!],
  ]);
  const mixed = await readThreadsElsewhere([member, { id: B, environmentId: old }], servers, read);
  expect(mixed).toEqual([
    { environmentId, projectId: A, threads: [child("1", B)] },
    { environmentId: old, projectId: B, threads: "cannot-say" },
  ]);
  expect(read).toHaveBeenCalledExactlyOnceWith({ environmentId, input: { projectId: A } });

  read.mockClear();
  expect(await readThreadsElsewhere([member], new Map(), read)).toMatchObject([
    { threads: "cannot-say" },
  ]);
  expect(read).not.toHaveBeenCalled();
});

it.each([
  { name: "fails", read: async () => AsyncResult.failure<never, string>(Cause.fail("no")) },
  { name: "stays silent", read: () => new Promise<never>(() => {}) },
])("does not hold up the question when the server $name", async ({ read }) => {
  const answer = await readThreadsElsewhere([member], serverThatDeletes([]), read, 1);
  expect(answer).toEqual([{ environmentId, projectId: A, threads: "no-answer" }]);
});
