import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  deriveProjectGroupLabel,
  pickableProjectGroups,
  type ProjectGroup,
} from "@t3tools/client-runtime/state/project-grouping";
import { deletedProjectTaskLines } from "@t3tools/client-runtime/state/deleted-tasks";
import {
  planProjectRemoval,
  readThreadsElsewhere,
  threadRefsElsewhere,
} from "@t3tools/client-runtime/state/projects";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
  shellSnapshotSequence,
} from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as Atom from "effect/reactivity/Atom";
import { msg, plural, part } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import type { AddProjectRoutes, SettingsRoutes } from "../../routes.ts";
import { environmentPresentations, environmentShell } from "../../state/environments.ts";
import { moveUnsentNewChats } from "../../state/newChat.ts";
import { projectEnvironment, projectGroupsAtom } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, sessionHasScope } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentThreadShells, readUnloadedThreadCount } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { SwipeActions } from "../../ui/SwipeActions.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import { readListsForDeletion } from "../home/confirmDeletion.ts";
import {
  ActionRow,
  ConfirmRow,
  FieldRow,
  Note,
  SettingsPage,
  TextBlock,
  ToggleRow,
} from "./controls.tsx";
import type { RowQuestion } from "./confirmRow.logic.ts";
import { ProjectRepositoriesSection } from "./ProjectRepositoriesSection.tsx";

type Navigation = StackNavigationProp<SettingsRoutes & AddProjectRoutes>;

const checkoutCount = (count: number, m: MessageResolver) =>
  m(
    msg`${plural({ count }, { one: part`${{ count }} checkout`, other: part`${{ count }} checkouts` })}`,
  );

type Presentations = Atom.Type<typeof environmentPresentations.presentationsAtom>;

const isConnected = (presentations: Presentations, project: EnvironmentProject) =>
  presentations.get(project.environmentId)?.connection.phase === "connected";

/** Connected machines where this session may remove projects. */
const removableEnvironmentIdsAtom = Atom.make(
  (get) =>
    new Set(
      [...get(environmentPresentations.presentationsAtom)].flatMap(([id, { connection }]) =>
        connection.phase === "connected" &&
        sessionHasScope(get(environmentSession.sessionStateAtom(id)), AuthOrchestrationOperateScope)
          ? [id]
          : [],
      ),
    ),
).pipe(Atom.withLabel("nitro:removable-project-environments"));

type Removal = ReturnType<typeof planProjectRemoval<EnvironmentThreadShell>>;

/** Asks the servers what goes in other projects, then plans with the threads held by then. */
async function planRemoval(
  group: ProjectGroup<EnvironmentProject>,
  targets: ReadonlyArray<EnvironmentProject>,
  m: MessageResolver,
): Promise<Removal> {
  const serverConfigs = appAtomRegistry.get(environmentServerConfigsAtom);
  const [elsewhere, lists] = await Promise.all([
    readThreadsElsewhere(targets, serverConfigs, (target) =>
      runAtomCommand(appAtomRegistry, projectEnvironment.threadsElsewhere, target, {
        reportFailure: false,
      }),
    ),
    readListsForDeletion(targets.map((target) => target.environmentId)),
  ]);
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const threads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
  const members = group.members.map((member) => member.project);
  const removal = planProjectRemoval(
    {
      members: targets.map((member) => ({
        ...member,
        environmentLabel: presentations.get(member.environmentId)?.entry.target.label ?? null,
      })),
      groupMemberCount: members.length,
      hasOtherMembers: false,
      checkouts: members,
      displayName: deriveProjectGroupLabel({
        groupKey: group.key,
        representative: members[0]!,
        members,
      }),
      threads,
      elsewhere,
      serverConfigs,
      unloadedThreadCount: readUnloadedThreadCount(targets, threads),
      snapshotSequence: (environmentId) =>
        shellSnapshotSequence(appAtomRegistry.get(environmentShell.stateValueAtom(environmentId))),
    },
    m,
  );
  const lines = deletedProjectTaskLines(targets, threadRefsElsewhere(elsewhere), lists, m);
  return { ...removal, confirmationMessage: [removal.confirmationMessage, ...lines].join("\n") };
}

/** Runs `deleteAll`, then moves the unsent chats of the checkouts it removed, even if it stopped early. */
async function removeMembers(
  removal: Removal,
  deleteAll: (
    deleteMember: (member: EnvironmentProject) => Promise<AtomCommandResult<unknown, unknown>>,
  ) => Promise<boolean>,
): Promise<boolean> {
  const removed: EnvironmentProject[] = [];
  const allRemoved = await deleteAll(async (member) => {
    const result = await runAtomCommand(appAtomRegistry, projectEnvironment.delete, {
      environmentId: member.environmentId,
      input: { projectId: member.id, force: true, ...removal.confirmedThreads(member) },
    });
    if (result._tag === "Success") removed.push(member);
    return result;
  });
  for (const { from, to } of removal.draftMoves(removed)) {
    if (to === undefined) continue;
    await moveUnsentNewChats(
      { environmentId: from.environmentId, projectId: from.id },
      { environmentId: to.environmentId, projectId: to.id },
    );
  }
  return allRemoved;
}

/** The project that is being removed, from the tap on: its servers are asked before the person is. */
const removingKeyAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:removing-project"),
);

async function confirmRemoveProject(group: ProjectGroup<EnvironmentProject>): Promise<boolean> {
  if (appAtomRegistry.get(removingKeyAtom) !== null) return false;
  const members = group.members.map((member) => member.project);
  appAtomRegistry.set(removingKeyAtom, group.key);
  try {
    const removal = await planRemoval(group, members, mNow);
    const confirmed = await confirmAlert({
      title: mNow(msg("Remove project")),
      message: removal.confirmationMessage,
      confirmTitle: mNow(msg("Remove project")),
      destructive: true,
    });
    if (!confirmed) return false;
    // A machine can drop while the alert is open; stopping here keeps the project whole.
    const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
    const offline = members.find((member) => !isConnected(presentations, member));
    if (offline !== undefined) {
      const host = presentations.get(offline.environmentId)?.entry.target.label;
      void showAlert(
        mNow(msg`Failed to remove "${{ project: offline.title }}"`),
        host === undefined
          ? mNow(msg("This environment is not connected."))
          : mNow(msg`${{ host }} is not connected.`),
      );
      return false;
    }
    return await removeMembers(removal, async (deleteMember) => {
      for (const member of members) {
        const failure = failureText(await deleteMember(member));
        if (failure !== null) {
          void showAlert(mNow(msg`Failed to remove "${{ project: member.title }}"`), failure);
          return false;
        }
      }
      return true;
    });
  } finally {
    appAtomRegistry.set(removingKeyAtom, null);
  }
}

export function ProjectsScreen() {
  const navigation = useNavigation<Navigation>();
  const m = useMessages();
  const theme = useTheme();
  const groups = useAtomValue(projectGroupsAtom);
  const removableEnvironmentIds = useAtomValue(removableEnvironmentIdsAtom);
  const removingKey = useAtomValue(removingKeyAtom);
  const open = pickableProjectGroups(groups);
  const archived = groups.filter((group) => group.archived);
  const row = (group: ProjectGroup<EnvironmentProject>) => {
    const content = (
      <GroupedRow
        key={group.key}
        icon={group.pinned ? "pin" : "folder"}
        title={group.label}
        subtitle={checkoutCount(group.members.length, m)}
        {...(group.offline ? { detail: m(msg({ context: "connection status" })`Offline`) } : {})}
        chevron
        disabled={group.key === removingKey}
        accessory={group.key === removingKey ? <ActivityIndicator /> : null}
        onPress={() => navigation.push("Project", { groupKey: group.key })}
      />
    );
    if (!group.members.every(({ project }) => removableEnvironmentIds.has(project.environmentId))) {
      return content;
    }
    const action = { id: "remove", systemImage: "trash" };
    return (
      <SwipeActions
        key={group.key}
        resetKey={group.key}
        background={theme.groupedCard}
        actions={[
          {
            ...action,
            title: m(msg("Remove")),
            accessibilityLabel: m(msg`Remove ${{ name: group.label }}`),
            tone: "danger",
            fullSwipe: "close",
          },
        ]}
        onAction={() => confirmRemoveProject(group)}
      >
        <ContextMenu
          items={[{ ...action, title: m(msg("Remove project")), destructive: true }]}
          onSelect={() => void confirmRemoveProject(group)}
        >
          {content}
        </ContextMenu>
      </SwipeActions>
    );
  };
  return (
    <SettingsPage lazy>
      <GroupedSection key="add">
        <GroupedRow
          icon="plus"
          title={m(msg("Add project"))}
          subtitle={m(msg("Clone a repository, open a folder, or start a new one"))}
          chevron
          onPress={() => navigation.push("AddProject", undefined)}
        />
      </GroupedSection>
      {groups.length === 0 ? (
        <Note>{m(msg("Connect an environment with projects to manage them."))}</Note>
      ) : null}
      {open.length > 0 ? (
        <GroupedSection footer={m(msg("Grouped as Settings → General says."))}>
          {open.map(row)}
        </GroupedSection>
      ) : null}
      {archived.length > 0 ? (
        <GroupedSection
          title={m(msg({ context: "section heading for archived projects" })`Archived`)}
        >
          {archived.map(row)}
        </GroupedSection>
      ) : null}
    </SettingsPage>
  );
}

function failureText(result: AtomCommandResult<unknown, unknown>): string | null {
  if (result._tag === "Success") return null;
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error
    ? (errorDisplayMessage(failure, mNow) ?? failure.message)
    : mNow(msg("An error occurred."));
}

export function ProjectScreen() {
  const { groupKey } = useRoute().params as SettingsRoutes["Project"];
  const m = useMessages();
  const group = useAtomValue(projectGroupsAtom).find((entry) => entry.key === groupKey);
  if (group === undefined) {
    return (
      <SettingsPage lazy>
        <Note>{m(msg("This project is no longer on a connected environment."))}</Note>
      </SettingsPage>
    );
  }
  return <ProjectOverview key={group.key} group={group} />;
}

function ProjectOverview(props: { readonly group: ProjectGroup<EnvironmentProject> }) {
  const navigation = useNavigation<Navigation>();
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const members = props.group.members.map((member) => member.project);
  const displayName = deriveProjectGroupLabel({
    groupKey: props.group.key,
    representative: members[0]!,
    members,
  });
  const [name, setName] = useState(displayName);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labelOf = (project: EnvironmentProject) =>
    presentations.get(project.environmentId)?.entry.target.label ?? null;
  const connected = (project: EnvironmentProject) => isConnected(presentations, project);
  const canOrganize = members.every(
    (member) =>
      connected(member) &&
      presentations.get(member.environmentId)?.serverConfig?.environment.capabilities
        .projectOrganization === true,
  );

  const runAll = async (
    targets: ReadonlyArray<EnvironmentProject>,
    action: (member: EnvironmentProject) => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    if (pending) return false;
    setPending(true);
    setError(null);
    for (const member of targets) {
      const failure = failureText(await action(member));
      if (failure !== null) {
        setPending(false);
        setError(`${member.title}: ${failure}`);
        return false;
      }
    }
    setPending(false);
    return true;
  };
  const update = (input: {
    readonly title?: string;
    readonly pinned?: boolean;
    readonly archived?: boolean;
  }) =>
    runAll(members, (member) =>
      runAtomCommand(appAtomRegistry, projectEnvironment.update, {
        environmentId: member.environmentId,
        input: { projectId: member.id, ...input },
      }),
    );
  // All of it is of the first tap: later renders may hold checkouts and threads nobody asked about.
  const removalOf = (targets: ReadonlyArray<EnvironmentProject>) => ({
    ask: async (): Promise<RowQuestion> => {
      const removal = await planRemoval(props.group, targets, m);
      return {
        confirmTitle: removal.confirmationMessage,
        onConfirm: () =>
          void removeMembers(removal, (deleteMember) => runAll(targets, deleteMember)).then(
            (removed) => {
              if (!removed || !removal.isWholeGroup) return;
              // goBack() closes whichever page is on top, and the user may have left this one.
              const top = navigation.getState().routes.at(-1);
              if (top?.name !== "Project") return;
              const { groupKey } = top.params as SettingsRoutes["Project"];
              if (groupKey === props.group.key) navigation.goBack();
            },
          ),
      };
    },
  });
  const trimmed = name.trim();
  const offline = members.find((member) => member.offline);

  return (
    <SettingsPage lazy>
      {offline === undefined ? null : (
        <GroupedSection
          footer={m(msg`${{ host: labelOf(offline) ?? m(msg("Environment")) }} is not connected.`)}
        >
          <GroupedRow
            icon="desktopcomputer"
            title={m(msg("Manage environments"))}
            chevron
            onPress={() => navigation.push("Environments", undefined)}
          />
        </GroupedSection>
      )}
      <GroupedSection title={m(msg("Project"))} footer={checkoutCount(members.length, m)}>
        <FieldRow
          placeholder={m(msg("Project name"))}
          defaultValue={displayName}
          onChange={setName}
        />
        <ActionRow
          icon="checkmark.circle"
          title={m(msg("Save project name"))}
          busy={pending}
          disabled={trimmed === "" || trimmed === displayName || !members.every(connected)}
          onPress={() => void update({ title: trimmed })}
        />
      </GroupedSection>
      <GroupedSection
        title={m(msg("Organize"))}
        {...(canOrganize
          ? {}
          : { footer: m(msg("Connect every machine with this project to change this.")) })}
      >
        <ToggleRow
          title={m(msg({ context: "verb, keep the project at the top" })`Pin`)}
          description={m(msg("Pinned projects come first in project pickers."))}
          value={props.group.pinned}
          disabled={!canOrganize || pending}
          onChange={(pinned) => void update({ pinned })}
        />
        <ToggleRow
          title={m(msg("Archive project"))}
          description={m(msg("Hidden from project pickers. Threads and files are kept."))}
          value={props.group.archived}
          disabled={!canOrganize || pending}
          onChange={(archived) => void update({ archived })}
        />
      </GroupedSection>
      <GroupedSection title={m(msg("Checkouts"))}>
        {members.flatMap((member) => [
          <TextBlock
            key={`${member.environmentId}:${member.id}`}
            title={labelOf(member) ?? m(msg("Environment"))}
            lines={[member.workspaceRoot]}
          />,
          ...(members.length > 1
            ? [
                <ConfirmRow
                  key={`${member.environmentId}:${member.id}:remove`}
                  icon="minus.circle"
                  title={m(msg("Remove checkout"))}
                  destructive
                  disabled={pending || !connected(member)}
                  {...removalOf([member])}
                />,
              ]
            : []),
        ])}
      </GroupedSection>
      {members.map((member) => (
        <ProjectRepositoriesSection
          key={`${member.environmentId}:${member.id}`}
          member={member}
          title={
            members.length === 1
              ? m(msg("Repositories"))
              : m(msg`Repositories · ${{ environment: labelOf(member) ?? m(msg("Environment")) }}`)
          }
        />
      ))}
      <GroupedSection>
        <ConfirmRow
          icon="trash"
          title={m(msg("Remove project"))}
          destructive
          disabled={pending || !members.every(connected)}
          {...removalOf(members)}
        />
      </GroupedSection>
      {error === null ? null : <Note tone="danger">{error}</Note>}
    </SettingsPage>
  );
}
