import {
  APPROVAL_OUTSIDE,
  approvalChangeLines,
  approvalChangeNotes,
  approvalOutsidePaths,
} from "@t3tools/client-runtime/state/approval-file-change";
import type { ApprovalTextPart } from "@t3tools/client-runtime/state/thread-requests";
import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import { useMessages } from "gt-react";
import { cn } from "~/lib/utils";

function ApprovalParts({ parts }: { parts: ReadonlyArray<ApprovalTextPart> }) {
  return parts.map((part, index) => (
    <span
      // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
      key={index}
      className={part.named ? "rounded-xs bg-warning-surface text-warning-foreground" : undefined}
    >
      {part.text}
    </span>
  ));
}

/** Files that lie outside the thread's folder, by their real place, above all else on the card. */
export function ApprovalOutsideNote({
  change,
}: {
  change: ProviderApprovalFileChange | undefined;
}) {
  const m = useMessages();
  return approvalOutsidePaths(change).map((parts, index) => (
    <span
      // oxlint-disable-next-line react/no-array-index-key -- places never reorder and two may read alike
      key={index}
      className="block font-sans text-xs text-warning-foreground select-text! wrap-anywhere"
    >
      {m(APPROVAL_OUTSIDE)}{" "}
      <span className="font-mono">
        <ApprovalParts parts={parts} />
      </span>
    </span>
  ));
}

/** The lines of a file change, the wrapped rest of each set in. Lines that stay are dimmed. */
export function ApprovalChangeLines({ parts }: { parts: ReadonlyArray<ApprovalTextPart> }) {
  return approvalChangeLines(parts).map((line, lineIndex) => (
    <span
      // oxlint-disable-next-line react/no-array-index-key -- lines never reorder and two may read alike
      key={lineIndex}
      className={cn("block ps-4 -indent-4", line.sign === " " && "text-muted-foreground")}
    >
      {line.sign}
      <ApprovalParts parts={line.parts} />
    </span>
  ));
}

/** Why the card shows no line, or what must be known about those it shows. */
export function ApprovalChangeNote({ change }: { change: ProviderApprovalFileChange | undefined }) {
  const m = useMessages();
  return approvalChangeNotes(change).map((note) => (
    <span key={note} className="block font-sans text-xs text-warning-foreground">
      {m(note)}
    </span>
  ));
}
