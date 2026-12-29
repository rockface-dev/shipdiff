import { hasIssueCommentDraft } from "@t3tools/client-runtime/state/issues";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type M, msg } from "gt-react-native";

import { appAtomRegistry } from "./atom-registry";
import { parseLegacyNewTaskDraftKey } from "./new-task-draft-key";
import { threadOutboxManager } from "./thread-outbox";
import {
  composerDraftsAtom,
  dropUnreadableComposerDrafts,
  removeComposerDraftsForEnvironment,
  waitForComposerDraftsLoaded,
} from "./use-composer-drafts";

/** Whether removing the computer deletes something of the person's that exists only on this phone. */
async function hasUnsentWork(environmentId: EnvironmentId): Promise<boolean> {
  await waitForComposerDraftsLoaded();
  if (!(await threadOutboxManager.load())) return true;
  const queues = appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom);
  if (Object.values(queues).some((queue) => queue[0]?.environmentId === environmentId)) return true;
  if (hasIssueCommentDraft(appAtomRegistry, environmentId)) return true;

  // The same choice the removal makes; a draft that holds only a picked model is no loss.
  const drafts = appAtomRegistry.get(composerDraftsAtom);
  const kept = removeComposerDraftsForEnvironment(drafts, environmentId);
  const goes = Object.entries(drafts).some(
    ([key, draft]) =>
      kept[key] === undefined && (draft.text.trim() !== "" || draft.attachments.length > 0),
  );
  if (goes) return true;
  let unreadable = false;
  dropUnreadableComposerDrafts((key, { project }) => {
    unreadable ||=
      key.startsWith(`${environmentId}:`) ||
      (project?.environmentId ?? parseLegacyNewTaskDraftKey(key)?.environmentId) === environmentId;
    // Only looked at: none is dropped here.
    return false;
  });
  return unreadable;
}

/** A paragraph for the question before a computer is removed, or nothing. In doubt it is said. */
export async function unsentWorkNote(environmentId: EnvironmentId, m: M): Promise<string> {
  const unsent = await hasUnsentWork(environmentId).catch(() => true);
  return unsent ? `\n\n${m(msg("Messages and drafts not yet sent to it are deleted too."))}` : "";
}
