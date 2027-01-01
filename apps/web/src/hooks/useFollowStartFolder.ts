import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ServerLifecycleWelcomePayload } from "@t3tools/contracts/server";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect, useRef } from "react";

import { hasPendingKeys } from "../components/chat/pendingKeys";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import { composerDraftHasUserContent, DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useProject } from "../state/entities";
import { useNewThreadHandler } from "./useHandleNewThread";
import { getLocalStorageItem, setLocalStorageItem } from "./useLocalStorage";

/** The start of the server that a page of this browser has already followed. */
export const FOLLOWED_START_STORAGE_KEY = "t3code:followed-start:v1";

function readFollowedStart(): string | null {
  try {
    return getLocalStorageItem(FOLLOWED_START_STORAGE_KEY, Schema.String);
  } catch {
    return null;
  }
}

function saveFollowedStart(start: string) {
  try {
    setLocalStorageItem(FOLLOWED_START_STORAGE_KEY, start, Schema.String);
  } catch {
    // Without storage another tab follows the same start once more.
  }
}

const MODIFIER_KEYS = new Set(["Alt", "AltGraph", "Control", "Meta", "Shift"]);

/** A click into the message field asks for nothing yet; what is typed there does. */
function isOwnAct(event: Event): boolean {
  if (event instanceof KeyboardEvent) return !MODIFIER_KEYS.has(event.key);
  return !(
    (event.type === "pointerdown" || event.type === "click") &&
    event.target instanceof Element &&
    event.target.closest("[contenteditable='true']") !== null
  );
}

// A screen reader presses a button with a click alone.
const ACTS = ["keydown", "pointerdown", "click", "paste", "drop"] as const;

function draftIsUntouched(draftId: DraftId): boolean {
  return (
    !hasPendingKeys(draftId) &&
    countPreparingComposerImages(draftId) === 0 &&
    !composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(draftId))
  );
}

/**
 * Started in a project's folder, the server names that project, but a browser that was here before
 * has by then opened a new thread in the project used last. This moves the page on to the folder's
 * project, once for each start of the server, and only while it stands on the empty new thread that
 * it opened by itself: nobody has clicked or typed, and the page came from the home address.
 */
export function useFollowStartFolder(input: {
  readonly enabled: boolean;
  readonly pathname: string;
  readonly welcome: ServerLifecycleWelcomePayload | null;
}) {
  const { enabled, pathname, welcome } = input;
  const hint =
    welcome?.bootstrapProjectId !== undefined && welcome.startedAt !== undefined
      ? {
          project: scopeProjectRef(welcome.environment.environmentId, welcome.bootstrapProjectId),
          start: `${welcome.environment.environmentId}:${welcome.startedAt}`,
          threadId: welcome.bootstrapThreadId,
        }
      : null;
  // The list can come after the hint, and lack a project that this start has just made.
  const project = useProject(hint?.project ?? null);
  const openNewThread = useNewThreadHandler();
  const router = useRouter();
  // Over: this page load follows nothing any more.
  const page = useRef({
    over: !enabled || pathname !== "/",
    ownDraft: null as string | null,
    start: null as string | null,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the first thing a person does in the window
  useEffect(() => {
    const onAct = (event: Event) => {
      if (isOwnAct(event)) page.current.over = true;
    };
    for (const type of ACTS) window.addEventListener(type, onAct, { capture: true });
    return () => {
      for (const type of ACTS) window.removeEventListener(type, onAct, { capture: true });
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates the router when the server says where it was started
  useEffect(() => {
    const state = page.current;
    if (state.over) return;
    if (pathname !== "/") {
      if (hint?.threadId !== undefined && state.ownDraft === null) {
        // The hint came first and the page has gone straight there. The router writes an id's colon
        // as %3A.
        const { pathname: hinted } = router.buildLocation({
          to: "/$environmentId/$threadId",
          params: { environmentId: hint.project.environmentId, threadId: hint.threadId },
        });
        if (pathname === hinted) saveFollowedStart(hint.start);
      }
      state.ownDraft ??= pathname;
      if (!pathname.startsWith("/draft/") || pathname !== state.ownDraft) {
        state.over = true;
        return;
      }
    } else if (state.ownDraft !== null) {
      state.over = true;
      return;
    }
    if (welcome === null) return;
    // Only the first word of the server counts. One that was started again while the page was open
    // moves nobody, also when the start before it named no project.
    if (hint === null) {
      state.over = true;
      return;
    }
    state.start ??= hint.start;
    if (state.start !== hint.start || readFollowedStart() === hint.start) {
      state.over = true;
      return;
    }
    if (state.ownDraft === null || project === null || project.archivedAt != null) return;
    state.over = true;
    const draftId = DraftId.make(state.ownDraft.slice("/draft/".length));
    const draft = useComposerDraftStore.getState().getDraftSession(draftId);
    if (draft === null || draft.promotedTo != null || !draftIsUntouched(draftId)) return;
    saveFollowedStart(hint.start);
    if (draft.environmentId === project.environmentId && draft.projectId === project.id) return;
    void openNewThread(hint.project, { replace: true }).catch(() => undefined);
  });
}
