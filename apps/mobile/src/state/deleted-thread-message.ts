import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { restoredNewTaskDraftKey } from "./new-task-draft-key";
import { environmentProjects } from "./projects";
import {
  confirmThreadOutboxMessageQueued,
  threadOutboxManager,
  threadOutboxRevision,
} from "./thread-outbox";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import { removeThreadOutboxMessage } from "./thread-outbox-removal";
import {
  appendComposerDraftAttachments,
  flushComposerDrafts,
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  updateComposerDraftSettings,
} from "./use-composer-drafts";
import { editingQueuedMessageIdsAtom } from "./use-thread-outbox";

/** The thread's own project, or the first one left there; the composer lets the person change it. */
function projectFor(message: QueuedThreadMessage): ProjectId | undefined {
  const own = message.threadProjectId;
  const left = appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .filter((project) => project.environmentId === message.environmentId);
  return (left.find((project) => project.id === own) ?? left[0])?.id ?? own;
}

/**
 * A deleted thread has no composer to hand its message back to, so the message becomes a new task's
 * draft: a "Draft" row at the top of the thread list. It leaves the queue only once that is stored.
 */
export async function handBackDeletedThreadMessage(message: QueuedThreadMessage): Promise<void> {
  const { environmentId, threadId, messageId } = message;
  // A newer edit of the message is the queue's next head, and is handed back instead.
  if (!(await confirmThreadOutboxMessageQueued(message))) return;
  const revision = threadOutboxRevision(messageId);
  const editing = () => appAtomRegistry.get(editingQueuedMessageIdsAtom)[messageId] === true;
  const remove = () => removeThreadOutboxMessage(message, revision, () => !editing());
  // A command such as `/goal clear` was about that thread alone.
  if (message.restoreToDraft === false) return void (await remove());

  const projectId = projectFor(message);
  if (projectId === undefined) throw new Error("No project to keep the message in yet.");
  const draftKey = restoredNewTaskDraftKey(messageId);
  await mergeComposerDraftContent(draftKey, {
    text: message.text,
    context: message.context,
    attachments: [],
  });
  const kept = new Set(getComposerDraftSnapshot(draftKey).attachments.map(({ id }) => id));
  appendComposerDraftAttachments(
    draftKey,
    message.attachments.filter(({ id }) => !kept.has(id)),
    { restore: true },
  );
  updateComposerDraftSettings(draftKey, {
    ...(message.modelSelection ? { modelSelection: message.modelSelection } : {}),
    ...(message.runtimeMode ? { runtimeMode: message.runtimeMode } : {}),
    project: { environmentId, projectId, createdAt: message.createdAt },
  });
  await flushComposerDrafts();
  if (!(await remove())) return;

  const waiting = appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)[
    scopedThreadKey(environmentId, threadId)
  ];
  // One word for a thread's whole queue, after its last message.
  if (waiting && waiting.length > 0) return;
  const m = await getMessages();
  Dialog.alert(
    m(msg("Could not send queued message")),
    m(msg("This thread was deleted. Your message is now a draft at the top of the list.")),
  );
}
