// oxlint-disable effecttsgo/global-timers -- the question waits in a press, outside any Effect fiber.
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectThreadElsewhere } from "@t3tools/contracts/projectThreadsElsewhere";
import type { ServerConfig } from "@t3tools/contracts/server";
import { type M, msg } from "gt-i18n";

import { scopeThreadRef } from "../environment/scoped.ts";
import { projectWorktreeNote } from "../worktreeDeletionNotes.ts";
import type { EnvironmentProject } from "./models.ts";
import type { AtomCommandResult } from "./runtime.ts";
import { listPrograms } from "./runningPrograms.ts";
import { SCRATCH_PROJECT_TITLE } from "./scratchProjectTitle.ts";

/**
 * What removing `projectId` deletes in other projects. A server that is too old, or another
 * fork's, cannot say; whether it deletes any is then not known either.
 */
export interface ProjectThreadsElsewhere {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threads: ReadonlyArray<ProjectThreadElsewhere> | "no-answer" | "cannot-say";
  /** The project's own threads that a captain runs, which no list shows. */
  readonly takenOverHere?: ReadonlyArray<ThreadId> | undefined;
}

/**
 * Asks the servers, since no client holds these threads: a shell leaves idle subagents out. One
 * that is silent is not waited for.
 */
export function readThreadsElsewhere(
  members: ReadonlyArray<Pick<EnvironmentProject, "id" | "environmentId">>,
  serverConfigs: ReadonlyMap<EnvironmentId, ServerConfig>,
  read: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly projectId: ProjectId };
  }) => Promise<
    AtomCommandResult<
      {
        readonly threads: ReadonlyArray<ProjectThreadElsewhere>;
        readonly takenOverHere?: ReadonlyArray<ThreadId> | undefined;
      },
      unknown
    >
  >,
  timeoutMs = 3_000,
): Promise<ReadonlyArray<ProjectThreadsElsewhere>> {
  return Promise.all(
    members.map(async ({ environmentId, id: projectId }) => {
      const config = serverConfigs.get(environmentId);
      if (config?.environment.capabilities.projectThreadsElsewhere !== true)
        return { environmentId, projectId, threads: "cannot-say" };
      const timeout = new Promise<null>((resolve) => setTimeout(resolve, timeoutMs, null));
      const result = await Promise.race([read({ environmentId, input: { projectId } }), timeout]);
      return result?._tag === "Success"
        ? { environmentId, projectId, ...result.value }
        : { environmentId, projectId, threads: "no-answer" };
    }),
  );
}

export const COULD_NOT_CHECK_ELSEWHERE = msg(
  "Could not check for other threads that go with it, in this or other projects. Those would be deleted too.",
);

// A line break in a title would read as a line of the question.
export const elsewhereTitle = (projectTitle: string, resolve: M) =>
  projectTitle === SCRATCH_PROJECT_TITLE
    ? resolve(msg("No project"))
    : projectTitle.replace(/\s+/g, " ");

/** The person's own threads that go with their captain, and the way to keep them. */
export const takenOverLines = (
  titles: ReadonlyArray<string>,
  resolve: M,
  isCaptainArchived = false,
): string[] =>
  titles.length === 0
    ? []
    : [
        `${resolve(msg("Threads moved to the captain will be deleted too:"))} ${listPrograms(titles.map((title) => title.replace(/\s+/g, " ")))}`,
        isCaptainArchived
          ? resolve(
              msg(
                'To keep them, unarchive the captain first and choose "Stop being captain" in its menu.',
              ),
            )
          : resolve(msg('To keep them, choose "Stop being captain" in the captain\'s menu first.')),
      ];

/** How many threads go in other projects, and in which: one title for each thread. */
export const threadsElsewhereLine = (titles: ReadonlyArray<string>, resolve: M) =>
  `${resolve(msg("Threads its agents started in other projects will be deleted too:"))} ${titles.length} (${[...new Set(titles)].join(", ")})`;

export const elsewhereWorktreeLine = (project: string, note: string, resolve: M) =>
  `${resolve(msg`Unused worktrees of its threads in ${{ project }} are deleted.`)} ${note}`;

/** Each thread once, without those in a project that is removed as well: they are counted there. */
function threadsGoing(elsewhere: ReadonlyArray<ProjectThreadsElsewhere>) {
  const going = new Map<string, ProjectThreadElsewhere & ScopedThreadRef>();
  for (const { environmentId, threads } of elsewhere) {
    if (typeof threads === "string") continue;
    for (const thread of threads) {
      const isRemoved = elsewhere.some(
        (entry) => entry.environmentId === environmentId && entry.projectId === thread.projectId,
      );
      if (!isRemoved)
        going.set(`${environmentId}:${thread.threadId}`, { ...thread, environmentId });
    }
  }
  return [...going.values()];
}

/**
 * Those threads, and the project's own that no list holds, without their projects: a key made of a
 * ref that has both is the project's.
 */
export const threadRefsElsewhere = (
  elsewhere: ReadonlyArray<ProjectThreadsElsewhere>,
): ReadonlyArray<ScopedThreadRef> => [
  ...threadsGoing(elsewhere).map(({ environmentId, threadId }) =>
    scopeThreadRef(environmentId, threadId),
  ),
  ...elsewhere.flatMap(({ environmentId, takenOverHere = [] }) =>
    takenOverHere.map((threadId) => scopeThreadRef(environmentId, threadId)),
  ),
];

/** Whether removing them may delete threads in a project that stays. */
export const removalMayReach = (
  elsewhere: ReadonlyArray<ProjectThreadsElsewhere>,
  staying: Pick<EnvironmentProject, "id" | "environmentId">,
) =>
  elsewhere.some(
    ({ environmentId, threads }) =>
      environmentId === staying.environmentId &&
      (typeof threads === "string" || threads.some((thread) => thread.projectId === staying.id)),
  );

/** The same for the question, and whether files of theirs may go. */
export function threadsElsewhereNotes(
  elsewhere: ReadonlyArray<ProjectThreadsElsewhere>,
  serverConfigs: ReadonlyMap<EnvironmentId, ServerConfig> | undefined,
  resolve: M,
): { readonly lines: ReadonlyArray<string>; readonly filesMayGo: boolean } {
  const threads = threadsGoing(elsewhere);
  const startedByAgents = threads.filter((thread) => thread.takenOverTitle === undefined);
  const unanswered = elsewhere.some((entry) => entry.threads === "no-answer");
  const cannotSay = elsewhere.some((entry) => entry.threads === "cannot-say");
  const projects = [
    ...Map.groupBy(threads, (thread) => `${thread.environmentId}:${thread.projectId}`).values(),
  ].map((group) => {
    const { environmentId, projectId, projectTitle } = group[0]!;
    return {
      title: elsewhereTitle(projectTitle, resolve),
      note: projectWorktreeNote(serverConfigs?.get(environmentId), projectId, resolve),
    };
  });
  const fileLines = projects.flatMap(({ title, note }) =>
    note === null ? [] : [elsewhereWorktreeLine(title, note, resolve)],
  );
  return {
    lines: [
      ...takenOverLines(
        threads.flatMap((thread) => thread.takenOverTitle ?? []),
        resolve,
        threads.some((thread) => thread.captainArchived),
      ),
      ...(startedByAgents.length === 0
        ? []
        : [
            threadsElsewhereLine(
              startedByAgents.map((thread) => elsewhereTitle(thread.projectTitle, resolve)),
              resolve,
            ),
          ]),
      ...(unanswered ? [resolve(COULD_NOT_CHECK_ELSEWHERE)] : []),
      ...(cannotSay
        ? [
            resolve(
              msg(
                "Threads in other projects may be deleted too. The server's version cannot say which.",
              ),
            ),
          ]
        : []),
      ...new Set(fileLines),
    ],
    filesMayGo: unanswered || cannotSay || fileLines.length > 0,
  };
}
