import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

import { removedProjectWorktreeLines } from "../worktreeDeletionNotes.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import {
  removalMayReach,
  type ProjectThreadsElsewhere,
  threadsElsewhereNotes,
} from "./threadsElsewhere.ts";
import { mSource, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";

export function planProjectRemoval<
  Thread extends Pick<EnvironmentThreadShell, "id" | "environmentId" | "projectId" | "lineage">,
>(
  options: {
    readonly members: ReadonlyArray<
      Pick<EnvironmentProject, "id" | "environmentId" | "title" | "workspaceRoot"> & {
        readonly environmentLabel?: string | null;
      }
    >;
    readonly groupMemberCount: number;
    readonly hasOtherMembers: boolean;
    /** Every checkout of the project, `members` included. */
    readonly checkouts: ReadonlyArray<Pick<EnvironmentProject, "id" | "environmentId">>;
    readonly displayName: string;
    readonly threads: ReadonlyArray<Thread>;
    /** The members' threads this client does not hold: older settled threads its shell left out. */
    readonly unloadedThreadCount?: number;
    /** The shell sequence `threads` were read at, per environment. */
    readonly snapshotSequence?: (environmentId: EnvironmentId) => number | undefined;
    readonly serverConfigs?: Parameters<typeof removedProjectWorktreeLines>[1];
    /** What the servers said goes in other projects, as `readThreadsElsewhere` answers. */
    readonly elsewhere?: ReadonlyArray<ProjectThreadsElsewhere>;
  },
  resolve: M = mSource,
) {
  const { members, groupMemberCount, hasOtherMembers, displayName, threads } = options;
  const memberKeys = new Set(members.map((member) => `${member.environmentId}:${member.id}`));
  const projectThreads = threads.filter((thread) =>
    memberKeys.has(`${thread.environmentId}:${thread.projectId}`),
  );
  // Side chats and subagents go with their parent but never show in thread lists.
  const threadCount =
    projectThreads.filter((thread) => isListedThreadLineage(thread.lineage)).length +
    (options.unloadedThreadCount ?? 0) +
    // A person's own, though a captain runs them.
    (options.elsewhere ?? []).reduce(
      (sum, { takenOverHere = [] }) => sum + takenOverHere.length,
      0,
    );
  const isWholeGroup = members.length === groupMemberCount;
  const targetKind = hasOtherMembers || !isWholeGroup ? "checkout" : "project";
  const singleMember = members.length === 1 ? members[0]! : null;
  const targetLabel = singleMember?.title ?? displayName;
  const worktreeLines = removedProjectWorktreeLines(members, options.serverConfigs, resolve);
  const elsewhere = threadsElsewhereNotes(options.elsewhere ?? [], options.serverConfigs, resolve);
  const othersUnaffected = !options.checkouts.some(
    (checkout) =>
      !memberKeys.has(`${checkout.environmentId}:${checkout.id}`) &&
      removalMayReach(options.elsewhere ?? [], checkout),
  );
  const confirmationMessage = [
    threadCount > 0
      ? targetKind === "checkout"
        ? resolve(
            msg`${plural(
              { count: threadCount },
              {
                one: part`Remove checkout "${{ label: targetLabel }}" and delete its ${{ count: threadCount }} thread?`,
                other: part`Remove checkout "${{ label: targetLabel }}" and delete its ${{ count: threadCount }} threads?`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count: threadCount },
              {
                one: part`Remove project "${{ label: targetLabel }}" and delete its ${{ count: threadCount }} thread?`,
                other: part`Remove project "${{ label: targetLabel }}" and delete its ${{ count: threadCount }} threads?`,
              },
            )}`,
          )
      : targetKind === "checkout"
        ? resolve(msg`Remove checkout "${{ label: targetLabel }}"?`)
        : resolve(msg`Remove project "${{ label: targetLabel }}"?`),
    ...(singleMember
      ? [
          resolve(msg`Path: ${{ path: singleMember.workspaceRoot }}`),
          ...(singleMember.environmentLabel
            ? [resolve(msg`Environment: ${{ environment: singleMember.environmentLabel }}`)]
            : []),
        ]
      : [resolve(msg`This removes ${{ count: members.length }} grouped project entries.`)]),
    ...(threadCount > 0
      ? [
          resolve(
            msg(
              "Those threads and any archived threads are deleted from T3 Code. Provider sessions are kept.",
            ),
          ),
        ]
      : [
          resolve(
            msg("Any archived threads are deleted from T3 Code. Provider sessions are kept."),
          ),
        ]),
    ...elsewhere.lines,
    ...worktreeLines,
    ...(!isWholeGroup || hasOtherMembers
      ? othersUnaffected
        ? [resolve(msg("Other entries in this grouped project are unaffected."))]
        : []
      : worktreeLines.length === 0 && !elsewhere.filesMayGo
        ? [resolve(msg("This removes only the project entries, not the files on disk."))]
        : []),
    resolve(msg("This action cannot be undone.")),
  ].join("\n");

  // Read now, with `threads`: a later sequence would vouch for threads this confirm never counted.
  const sequences = new Map(
    members.map((member) => [
      member.environmentId,
      options.snapshotSequence?.(member.environmentId),
    ]),
  );
  /** What a member's delete sends so the server refuses threads this confirm did not count. */
  const confirmedThreads = (member: Pick<EnvironmentProject, "id" | "environmentId">) => {
    const snapshotSequence = sequences.get(member.environmentId);
    const counted = options.elsewhere?.find(
      (entry) => entry.environmentId === member.environmentId && entry.projectId === member.id,
    )?.threads;
    const alsoElsewhere =
      counted !== undefined && typeof counted !== "string"
        ? { expectedThreadIdsElsewhere: counted.map((thread) => thread.threadId) }
        : {};
    return snapshotSequence === undefined
      ? alsoElsewhere
      : {
          ...alsoElsewhere,
          expectedThreadIds: projectThreads.flatMap((thread) =>
            thread.environmentId === member.environmentId && thread.projectId === member.id
              ? [thread.id]
              : [],
          ),
          snapshotSequence,
        };
  };

  /**
   * Where each removed checkout's unsent work goes, `to` being undefined when none is left. Call
   * once every delete has settled: a draft moved to a checkout that goes next would upload its
   * files there, and one dropped before a later delete fails would be lost for nothing.
   */
  const draftMoves = <Checkout extends Pick<EnvironmentProject, "id" | "environmentId">>(
    removed: ReadonlyArray<Checkout>,
  ) => {
    const left = options.checkouts.filter(
      (checkout) =>
        !removed.some(
          (gone) => gone.environmentId === checkout.environmentId && gone.id === checkout.id,
        ),
    );
    return removed.map((from) => ({
      from,
      // Uploads stay usable only on their own machine, so prefer another checkout there.
      to: left.find((checkout) => checkout.environmentId === from.environmentId) ?? left[0],
    }));
  };

  return {
    projectThreads,
    isWholeGroup,
    targetKind,
    confirmationMessage,
    confirmedThreads,
    draftMoves,
  };
}
