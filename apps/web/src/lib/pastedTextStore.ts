import type { ComposerFileAttachment } from "../composerDraftStore";
import { saveVoiceRecording } from "./voiceRecordingStore";

/**
 * A pasted text has no original file either, so its bytes stay beside the recordings. Nothing
 * deletes them at once, not even a send, because another tab's draft or a stashed prompt can hold
 * the same text. A later save does, an hour or more after this one, once nothing names the text.
 */
export function savePastedTexts(files: ReadonlyArray<ComposerFileAttachment>): void {
  for (const { file, id, source } of files) {
    if (file && source?._tag === "pasted-text") saveVoiceRecording(file, id);
  }
}
