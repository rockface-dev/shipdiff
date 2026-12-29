import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { getMessages, msg } from "gt-react";
import { useState } from "react";

import {
  composerDraftHasUserContent,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../composerDraftStore";
import { pickHomeProject } from "../homeDraft";
import { createNewThreadHandler } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readProjects, readVisibleThreadShells } from "../state/entities";
import { readEnvironment, readPrimaryEnvironmentId } from "../state/environments";
import { removedByThisWindow } from "../state/ownRemovals";
import { environmentSummaries } from "../state/presentation";
import { environmentThreadDetails } from "../state/threads";
import { stackedThreadToast, toastManager } from "./ui/toast";

type OpenThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "projectId" | "title" | "lineage"
>;

const leaving = new Set<string>();
const store = () => useComposerDraftStore.getState();
const hasContent = (target: ComposerThreadTarget) =>
  composerDraftHasUserContent(store().getComposerDraft(target));

function readTargetProject(thread: OpenThread | null) {
  const own = thread && readProject(scopeProjectRef(thread.environmentId, thread.projectId));
  if (own) return own;
  const primaryId = readPrimaryEnvironmentId();
  return pickHomeProject({
    projects: readProjects(),
    threads: readVisibleThreadShells(),
    connectedEnvironmentIds: appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom),
    primary: primaryId === null ? null : readEnvironment(primaryId),
  });
}

/** Opens a new thread with what was typed in a deleted one. False when there is nothing to carry. */
async function carryDraft(from: ScopedThreadRef, thread: OpenThread | null, router: AnyRouter) {
  const project = hasContent(from) ? readTargetProject(thread) : null;
  if (project === null) return false;
  // The draft it opens never has a text of its own.
  const opened = await createNewThreadHandler(router)(
    readNewThreadProjectRef(scopeProjectRef(project.environmentId, project.id)),
    { replace: true },
  );
  if (opened === null) return false;
  store().moveComposerContent(from, opened.draftId);
  return hasContent(opened.draftId);
}

async function leaveGoneThread(
  threadRef: ScopedThreadRef,
  thread: OpenThread | null,
  goHome: () => Promise<void>,
  router: AnyRouter,
): Promise<void> {
  const key = scopedThreadKey(threadRef);
  if (leaving.has(key)) return;
  leaving.add(key);
  try {
    // A thread also goes with its project, and a side chat with its parent.
    const gone = [threadRef.threadId, thread?.projectId, thread?.lineage.parentThreadId];
    if (removedByThisWindow(threadRef.environmentId, gone)) return await goHome();
    // An archived thread keeps its text, which is there again once it is restored.
    const archived = Option.exists(
      appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef)).data,
      (detail) => detail.thread.archivedAt !== null && detail.thread.deletedAt === null,
    );
    const kept = archived && hasContent(threadRef);
    const carried = !archived && (await carryDraft(threadRef, thread, router));
    if (!carried) await goHome();
    const m = await getMessages();
    const title = thread?.title;
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: archived ? m(msg("Archived thread")) : m(msg("This thread is no longer available")),
        description: !carried
          ? kept && title !== undefined
            ? m(msg`Your unsent message stays in “${{ title }}”. Unarchive the thread to go on.`)
            : title
          : title === undefined
            ? m(msg("Your unsaved edit was kept in the composer."))
            : m(msg`Your unsaved edit in “${{ title }}” was kept in the composer.`),
      }),
    );
  } finally {
    leaving.delete(key);
  }
}

/**
 * Leaves a thread that was deleted or archived elsewhere, says so, and keeps the typed text.
 * `shown` is the open thread's row, whose name is needed when the list has dropped it.
 */
export function useLeaveGoneThread(shown: EnvironmentThreadShell | null) {
  const router = useRouter();
  const [lastShown, setLastShown] = useState(shown);
  if (shown !== null && shown !== lastShown) setLastShown(shown);
  return useStableCallback((threadRef: ScopedThreadRef, goHome: () => Promise<void>) => {
    const wasShown =
      lastShown?.id === threadRef.threadId && lastShown.environmentId === threadRef.environmentId;
    return leaveGoneThread(threadRef, wasShown ? lastShown : null, goHome, router);
  });
}
