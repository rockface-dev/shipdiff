import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";

import { Notice } from "../../components/ui/Notice";
import { discardedEditsAtom, forgetDiscardedEdit } from "../../state/discarded-edit";
import { CopyTextButton } from "./CopyTextButton";

/** Offers the words of an edit that was thrown away. A send does not close it, as it does an error. */
export function DiscardedEditNotice(props: { readonly threadKey: string }) {
  const m = useMessages();
  const words = useAtomValue(discardedEditsAtom)[props.threadKey];
  if (words === undefined) return null;
  return (
    <View className="px-4 pb-3">
      <Notice
        message={m(msg("That message already started, so the edit was discarded."))}
        icon="exclamationmark.circle"
        iconTone="danger"
        floating
        action={<CopyTextButton text={words} accessibilityLabel={m(msg("Copy message"))} />}
        onDismiss={() => forgetDiscardedEdit(props.threadKey)}
      />
    </View>
  );
}
