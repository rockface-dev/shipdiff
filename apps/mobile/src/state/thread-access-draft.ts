import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Atom from "effect/reactivity/Atom";

import { scopedThreadKey } from "../lib/scopedEntities";
import { isNewTaskDraftKey } from "./new-task-draft-key";
import { isQueuedEditDraftKey } from "./queued-edit-draft-key";
import {
  composerDraftsAtom,
  getComposerDraftSnapshot,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

const draftKey = (ref: ScopedThreadRef) => scopedThreadKey(ref.environmentId, ref.threadId);

/** The access mode in this phone's draft of a started thread. */
export const threadAccessDraft = {
  held: (ref: ScopedThreadRef): RuntimeMode | null =>
    getComposerDraftSnapshot(draftKey(ref)).runtimeMode ?? null,
  hold: (ref: ScopedThreadRef, mode: RuntimeMode | null): void =>
    updateComposerDraftSettings(draftKey(ref), { runtimeMode: mode ?? undefined }),
};

/** All of them by thread key. A new task has its mode in the draft alone, whatever it is. */
export const heldAccessModesAtom = Atom.map(composerDraftsAtom, (drafts) =>
  Object.entries(drafts).flatMap(([key, draft]) =>
    draft.runtimeMode === undefined || isNewTaskDraftKey(key) || isQueuedEditDraftKey(key)
      ? []
      : [[key, draft.runtimeMode] as const],
  ),
);
