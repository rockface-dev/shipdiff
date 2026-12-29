import { getMessages, msg } from "gt-react";

import type { PersistedComposerImageAttachment } from "../composerDraftStore";
import { dataUrlToFile } from "./imageCompression";
import {
  type DraftsWithPictures,
  emptyDataUrl,
  hasBytes,
  keepPicture,
  mapPictures,
} from "./keptPictures";

/** What was tried for a picture, by its id: `safe` once its bytes are known to stand elsewhere. */
const tried = new Map<string, { readonly dataUrl: string; readonly safe: boolean }>();
let moving = false;
let notice: Promise<() => void> | null = null;

/** Empty when these bytes of the picture were not tried; an edited picture keeps its id. */
function outcome({ id, dataUrl }: PersistedComposerImageAttachment) {
  const last = tried.get(id);
  return last?.dataUrl === dataUrl ? last : undefined;
}

/** The drafts as they are written: a picture that made room for text leaves only its record. */
export function withoutMovedPictures<S extends DraftsWithPictures>(state: S): S {
  if (tried.size === 0) return state;
  const records = Object.values(state.draftsByThreadKey).flatMap(({ attachments }) => attachments);
  for (const [id, { dataUrl }] of tried) {
    // The bytes of a picture that no draft names are cleared, so one that comes back starts anew.
    if (!records.some((record) => record.id === id && record.dataUrl === dataUrl)) tried.delete(id);
  }
  return mapPictures(state, (record) =>
    outcome(record)?.safe ? { ...record, dataUrl: emptyDataUrl(record.mimeType) } : record,
  );
}

/**
 * The drafts did not fit. Moves their pictures out, so that the text of all drafts fits again, and
 * saves once more. When there is none left to move, says that nothing is saved.
 */
export async function makeRoomForText(
  drafts: DraftsWithPictures,
  saveAgain: () => void,
): Promise<void> {
  if (moving) return;
  const records = Object.values(drafts.draftsByThreadKey)
    .flatMap(({ attachments }) => attachments)
    .filter((record) => hasBytes(record) && !outcome(record));
  if (records.length === 0) {
    notice ??= showNotice();
    return;
  }
  moving = true;
  for (const record of records) {
    let safe = false;
    try {
      const file = dataUrlToFile(record.dataUrl, record.name, record.mimeType);
      safe = await keepPicture({ id: record.id, sizeBytes: record.sizeBytes, file });
    } catch {
      // Not a picture that can be read: it stays where it is.
    }
    tried.set(record.id, { dataUrl: record.dataUrl, safe });
  }
  moving = false;
  saveAgain();
}

/** The drafts are saved again. */
export function draftsSaved(): void {
  void notice?.then((close) => close());
  notice = null;
}

async function showNotice(): Promise<() => void> {
  // The notices read the drafts, whose store is still loading when it loads this module.
  const [{ stackedThreadToast, toastManager }, m] = await Promise.all([
    import("../components/ui/toast"),
    getMessages(),
  ]);
  const id = toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Unsent messages will not survive a reload")),
      description: m(
        msg(
          "Local storage is unavailable or full. Try again after freeing space or allowing storage.",
        ),
      ),
      timeout: 0,
      data: { hideCopyButton: true },
    }),
  );
  return () => toastManager.close(id);
}
