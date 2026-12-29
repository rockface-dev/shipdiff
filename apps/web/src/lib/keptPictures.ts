import { readComposerImageBytes } from "../components/chat/composerAttachmentFiles";
import {
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  DraftId,
  type PersistedComposerImageAttachment,
  useComposerDraftStore,
} from "../composerDraftStore";
import { readFileAsDataUrl } from "./imageCompression";

// It needs the draft store at its own start, and the draft store needs this file at its start.
const byteStore = () => import("./voiceRecordingStore");

type Picture = Pick<ComposerImageAttachment, "id" | "sizeBytes">;

/** An edited picture keeps its id. Its bytes stand beside the older ones and never replace them. */
export const pictureKey = ({ id, sizeBytes }: Picture) => `${id}:${sizeBytes}`;

/** Files whose bytes are known to stand in the browser database. */
const standing = new WeakSet<File>();
/** Versions of pictures that were given to it, also those that it refused. */
const given = new Set<string>();

/**
 * Pictures that do not fit into the saved drafts, which share about 5 MB with everything else in
 * local storage. Their bytes stay beside the voice recordings, and the draft keeps a record without
 * bytes. While these are missing, the picture's upload fails, and with it the send. Resolves to
 * whether exactly these bytes were read back.
 */
export async function keepPicture({
  file,
  ...picture
}: Picture & { readonly file: File }): Promise<boolean> {
  if (file.size === 0 || typeof indexedDB === "undefined") return false;
  given.add(pictureKey(picture));
  try {
    (await byteStore()).saveVoiceRecording(file, pictureKey(picture));
    const kept = await readKeptPicture(picture);
    if (kept && (await readFileAsDataUrl(kept)) === (await readFileAsDataUrl(file))) {
      if (standing.has(file)) return true;
      standing.add(file);
      // Saves the drafts again: the record of an edited picture is still of the version before it.
      useComposerDraftStore.setState((state) => state);
      return true;
    }
  } catch {
    // The same as a picture that is not there.
  }
  standing.delete(file);
  return false;
}

/** Keeps those of a draft's pictures whose bytes its records do not have. A save asks once for each. */
export function keepPicturesWithoutBytes(
  images: ReadonlyArray<ComposerImageAttachment>,
  records: ReadonlyArray<PersistedComposerImageAttachment>,
  once = false,
): void {
  const withBytes = new Set(records.filter(hasBytes).map(pictureKey));
  for (const image of images) {
    const key = pictureKey(image);
    if (!withBytes.has(key) && !(once && given.has(key))) void keepPicture(image);
  }
}

export async function readKeptPicture(picture: Picture): Promise<File | null> {
  if (typeof indexedDB === "undefined") return null;
  const { readVoiceRecording } = await byteStore();
  return readVoiceRecording({ name: pictureKey(picture), sizeBytes: picture.sizeBytes });
}

export const emptyDataUrl = (mimeType: string) => `data:${mimeType};base64,`;

export const hasBytes = ({ dataUrl, mimeType }: PersistedComposerImageAttachment) =>
  dataUrl !== emptyDataUrl(mimeType);

/** A record for every picture of the draft, in its order, also for one whose bytes are not saved. */
export function recordEveryPicture(
  { images, persistedAttachments }: ComposerThreadDraftState,
  records: PersistedComposerImageAttachment[],
): PersistedComposerImageAttachment[] {
  const byId = new Map(records.map((record) => [record.id, record]));
  const current = new Set(persistedAttachments.map(({ id }) => id));
  // What is left of an earlier save is older than a file that stands in the database.
  for (const { id, file } of images) if (!current.has(id) && standing.has(file)) byId.delete(id);
  if (images.every(({ id }) => byId.has(id))) return records;
  return images.map(
    ({ id, name, mimeType, sizeBytes, source }) =>
      byId.get(id) ?? {
        id,
        name,
        mimeType,
        sizeBytes,
        ...(source ? { source } : {}),
        dataUrl: emptyDataUrl(mimeType),
      },
  );
}

export interface DraftsWithPictures {
  readonly draftsByThreadKey: Readonly<
    Record<string, { readonly attachments: ReadonlyArray<PersistedComposerImageAttachment> }>
  >;
}

export function mapPictures<S extends DraftsWithPictures>(
  drafts: S,
  change: (
    record: PersistedComposerImageAttachment,
    draftKey: string,
  ) => PersistedComposerImageAttachment,
): S {
  const draftsByThreadKey = Object.fromEntries(
    Object.entries(drafts.draftsByThreadKey).map(([key, draft]) => [
      key,
      draft.attachments?.length
        ? { ...draft, attachments: draft.attachments.map((record) => change(record, key)) }
        : draft,
    ]),
  );
  return { ...drafts, draftsByThreadKey };
}

/** Merges this tab's drafts into those saved by all tabs; a picture's size tells its versions apart. */
export function mergeWithPictures<S extends DraftsWithPictures>(
  stored: S,
  local: S,
  baseline: S,
  merge: (stored: S, baseline: S) => S,
): S {
  const find = (drafts: S, draftKey: string, pictureId: string) =>
    drafts.draftsByThreadKey[draftKey]?.attachments?.find(({ id }) => id === pictureId);
  // A tab by itself reads bytes back, keeps them elsewhere and makes room. A picture that has its
  // bytes here and not there is therefore unchanged, and must not put this tab's text over a newer one.
  const own = (record: PersistedComposerImageAttachment, draftKey: string) => {
    const mine = find(local, draftKey, record.id);
    return mine?.sizeBytes === record.sizeBytes ? mine : undefined;
  };
  const saved = mapPictures(stored, (record, key) =>
    hasBytes(record) ? record : (own(record, key) ?? record),
  );
  const before = mapPictures(baseline, (record, key) => {
    const mine = own(record, key);
    return mine && !(hasBytes(mine) && hasBytes(record)) ? mine : record;
  });
  // A picture edited in another tab stays when this tab changed something else of the draft.
  return mapPictures(merge(saved, before), (record, key) => {
    const other = find(stored, key, record.id);
    const editedHere = find(baseline, key, record.id)?.sizeBytes !== record.sizeBytes;
    return other && !editedHere && other.sizeBytes !== record.sizeBytes ? other : record;
  });
}

/** Stands in for a picture saved without its bytes until they are read. */
export function pictureWithoutBytes(record: PersistedComposerImageAttachment): File {
  void putBytesBack(record);
  return new File([], record.name, { type: record.mimeType });
}

async function putBytesBack(record: PersistedComposerImageAttachment): Promise<void> {
  const file = await readKeptPicture(record);
  if (!file) return;
  await readComposerImageBytes(file);
  const { draftsByThreadKey, replaceImageFile } = useComposerDraftStore.getState();
  const waits = (image: ComposerImageAttachment) =>
    image.file.size === 0 && pictureKey(image) === pictureKey(record);
  for (const [key, { images }] of Object.entries(draftsByThreadKey)) {
    if (images.some(waits)) {
      replaceImageFile(DraftId.make(key), record.id, file);
    }
  }
}
