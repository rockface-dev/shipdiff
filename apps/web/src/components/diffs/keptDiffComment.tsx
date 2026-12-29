import type { FileDiffMetadata } from "@pierre/diffs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { reviewCommentRangeText } from "~/lib/composerContextRecords";
import {
  relocateDiffReviewComment,
  resolveDiffReviewPosition,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import type { DraftTextStore } from "./AnnotatableCodeView";
import { DiffCommentAnnotation } from "./DiffCommentAnnotation";

interface OpenDiffComment {
  fileKey: string;
  filePath: string;
  previousFilePath: string;
  fileVersion: number;
  comment: ReviewCommentContext;
}

// Session-only, like the panel's folds: one open comment for each thread and diff.
const keptByScopeKey = new Map<string, { draft: OpenDiffComment | null; texts: DraftTextStore }>();

function keepDraft(scopeKey: string, draft: OpenDiffComment | null) {
  const kept = keptByScopeKey.get(scopeKey);
  if (kept) kept.draft = draft;
}

/** The open comment of a diff. It outlives the view, which unmounts with its panel or thread. */
export function useKeptDiffComment(scopeKey: string, createTexts: () => DraftTextStore) {
  const [kept] = useState(() => {
    const { draft, texts } = keptByScopeKey.get(scopeKey) ?? { draft: null, texts: createTexts() };
    keptByScopeKey.set(scopeKey, { draft, texts });
    // A box without text is not worth opening again.
    return { restored: draft && texts.get(draft.comment.id).trim() ? draft : null, texts };
  });
  const [draft, setDraft] = useState(kept.restored);
  const [reopenedId, setReopenedId] = useState(kept.restored?.comment.id);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the open comment to the module's map, which the next mount reads
  useEffect(() => keepDraft(scopeKey, draft), [draft, scopeKey]);
  return { draft, setDraft, draftTextStore: kept.texts, reopenedId, setReopenedId };
}

/** Whether the diff has no row for the comment: its file is gone, or the code it quotes is. */
export function lacksCommentRow(
  { comment }: OpenDiffComment,
  fileDiff: FileDiffMetadata | undefined,
  isReopened: boolean,
) {
  const range = fileDiff && relocateDiffReviewComment(fileDiff, comment)?.selection;
  if (!range) return true;
  // The row of a reopened comment may be context that was expanded and is folded again.
  const side = range.endSide ?? range.side;
  return isReopened && resolveDiffReviewPosition(fileDiff, range.end, side) === null;
}

/** A box that comes back leaves the focus where it is, unless its older self still has it. */
export function isTypingInBox() {
  return !!document.activeElement?.matches("[data-diff-comment-annotation] textarea");
}

/** An open comment whose row is gone stands above the diff, with the code it is about. */
export function DiffCommentWithoutRow(props: {
  scopeKey: string;
  composerDraftTarget: ScopedThreadRef | DraftId;
  onClose?: () => void;
}) {
  const messages = useMessages();
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const [kept] = useState(() => keptByScopeKey.get(props.scopeKey));
  const comment = kept?.draft?.comment;
  // Without a view that holds it, a blank box is not worth opening again.
  const [text, setText] = useState(() => {
    const written = comment && kept?.texts.get(comment.id);
    return written?.trim() || props.onClose ? written : undefined;
  });
  const [focusOnMount] = useState(isTypingInBox);
  if (!kept || !comment || text === undefined) return null;
  const close = () => {
    kept.texts.clear(comment.id);
    keepDraft(props.scopeKey, null);
    setText(undefined);
    props.onClose?.();
  };
  return (
    <div data-comment-without-row className="shrink-0 border-b border-border/70 py-1">
      <p className="px-3 pt-1 font-mono text-2xs break-all text-muted-foreground">
        {comment.filePath} {reviewCommentRangeText(comment.rangeLabel, messages)}
      </p>
      <pre className="max-h-24 overflow-auto px-3 pt-1 text-2xs">{comment.diff}</pre>
      <DiffCommentAnnotation
        kind="draft"
        rangeLabel={comment.rangeLabel}
        text={text}
        onTextChange={(next) => {
          kept.texts.set(comment.id, next);
          setText(next);
        }}
        onCancel={close}
        onComment={(submitted) => {
          addReviewComment(props.composerDraftTarget, { ...comment, text: submitted });
          close();
        }}
        focusOnMount={focusOnMount}
      />
    </div>
  );
}
