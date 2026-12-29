import {
  type ApprovalTextPart,
  approvalChangeLines,
} from "@t3tools/client-runtime/state/thread-requests";
import { cn } from "~/lib/utils";

/** The lines of a file change, the wrapped rest of each set in. Lines that stay are dimmed. */
export function ApprovalChangeLines({ parts }: { parts: ReadonlyArray<ApprovalTextPart> }) {
  return approvalChangeLines(parts).map((line, lineIndex) => (
    <span
      // oxlint-disable-next-line react/no-array-index-key -- lines never reorder and two may read alike
      key={lineIndex}
      className={cn("block ps-4 -indent-4", line.sign === " " && "text-muted-foreground")}
    >
      {line.sign}
      {line.parts.map((part, index) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
          key={index}
          className={
            part.named ? "rounded-xs bg-warning-surface text-warning-foreground" : undefined
          }
        >
          {part.text}
        </span>
      ))}
    </span>
  ));
}
