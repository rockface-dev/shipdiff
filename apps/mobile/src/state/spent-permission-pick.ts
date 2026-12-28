import { scopedThreadKey } from "../lib/scopedEntities";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import {
  getComposerDraftSnapshot,
  updateComposerDraftSettings,
  waitForComposerDraftsLoaded,
} from "./use-composer-drafts";

/** A permission picked for one message goes out with it; later ones follow the thread again. */
export async function releaseSpentPermissionPick(message: QueuedThreadMessage): Promise<void> {
  if (message.runtimeMode === undefined) return;
  try {
    await waitForComposerDraftsLoaded();
  } catch {
    // The server has the message; drafts that cannot be read must not send it a second time.
    return;
  }
  const draftKey = scopedThreadKey(message.environmentId, message.threadId);
  if (getComposerDraftSnapshot(draftKey).runtimeMode !== message.runtimeMode) return;
  updateComposerDraftSettings(draftKey, { runtimeMode: undefined });
}
