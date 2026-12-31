import {
  APPROVAL_OUTSIDE,
  approvalChangeLines,
  approvalChangeNotes,
  approvalOutsidePaths,
} from "@t3tools/client-runtime/state/approval-file-change";
import type { ApprovalTextPart } from "@t3tools/client-runtime/state/thread-requests";
import type { ProviderApprovalFileChange } from "@t3tools/contracts/approvalFileChange";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/** The lines of a file change, their signs in a column that no wrapped rest reaches. */
export function ApprovalChangeLines(props: { readonly parts: ReadonlyArray<ApprovalTextPart> }) {
  return approvalChangeLines(props.parts).map((line, lineIndex) => {
    // Lines that stay are dimmed.
    const tone = /[-+]/u.test(line.sign) ? "text-foreground" : "text-foreground-secondary";
    return (
      // oxlint-disable-next-line react/no-array-index-key -- lines never reorder and two may read alike
      <View key={lineIndex} className="flex-row">
        <Text className={cn("min-w-3 font-sans text-sm leading-normal", tone)}>{line.sign}</Text>
        <Text className={cn("flex-1 font-sans text-sm leading-normal", tone)}>
          {line.parts.map((part, index) =>
            part.named ? (
              // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
              <Text key={index} className="text-warning-foreground">
                {part.text}
              </Text>
            ) : (
              part.text
            ),
          )}
        </Text>
      </View>
    );
  });
}

/** Files that lie outside the thread's folder, by their real place, above all else on the card. */
export function ApprovalOutsideNote(props: {
  readonly change: ProviderApprovalFileChange | undefined;
}) {
  const m = useMessages();
  return approvalOutsidePaths(props.change).map((parts, index) => (
    <Text
      // oxlint-disable-next-line react/no-array-index-key -- places never reorder and two may read alike
      key={index}
      selectable
      className="font-sans text-xs leading-normal text-warning-foreground"
    >
      {`${m(APPROVAL_OUTSIDE)} ${parts.map((part) => part.text).join("")}`}
    </Text>
  ));
}

/** Why the card shows no line, or what must be known about those it shows. */
export function ApprovalChangeNote(props: {
  readonly change: ProviderApprovalFileChange | undefined;
}) {
  const m = useMessages();
  return approvalChangeNotes(props.change).map((note) => (
    <Text key={note} className="font-sans text-xs leading-normal text-warning-foreground">
      {m(note)}
    </Text>
  ));
}
