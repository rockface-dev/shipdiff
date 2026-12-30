import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { copyText } from "../../platform/native.ts";
import { discardedEditsAtom, forgetDiscardedEdit } from "../../state/discardedEdit.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

const BUTTON = { width: 32, height: 32, justifyContent: "center", alignItems: "center" } as const;

/** Offers the words of an edit that was thrown away. A send does not close it. */
export function DiscardedEditNotice(props: { readonly threadKey: string }) {
  const theme = useTheme();
  const m = useMessages();
  const words = useAtomValue(discardedEditsAtom)[props.threadKey];
  if (words === undefined) return null;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 16,
        paddingRight: 4,
      }}
    >
      <Text fontSize={13} color={theme.danger} numberOfLines={3} layout={{ flex: 1 }}>
        {m(msg("That message already started, so the edit was discarded."))}
      </Text>
      <Pressable
        onPress={() => copyText(words)}
        accessibilityTitle={m(msg("Copy message"))}
        layout={BUTTON}
      >
        <Icon name="doc.on.doc" size={13} color={theme.iconSubtle} />
      </Pressable>
      <Pressable
        onPress={() => forgetDiscardedEdit(props.threadKey)}
        accessibilityTitle={m(msg("Dismiss message"))}
        layout={BUTTON}
      >
        <Icon name="xmark" size={11} color={theme.secondary} />
      </Pressable>
    </View>
  );
}
