import {
  type ApprovalTextPart,
  approvalChangeLines,
} from "@t3tools/client-runtime/state/thread-requests";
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
