import { View } from "react-native";

import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { T3Wordmark } from "./T3Wordmark";

const YELLOW = "#FFC21A";
const INK = "#17140D";

/**
 * The ship beside our name: yellow on dark; on light in ink in its yellow square, `size` high, because
 * yellow alone is too weak there. The name beside it is what a screen reader says.
 */
export function LogoShip(props: { readonly size: number }) {
  const { themeAppearance } = useAppearancePreferences();
  const dark = themeAppearance === "dark";
  return (
    <View
      accessibilityElementsHidden
      accessibilityIgnoresInvertColors
      importantForAccessibility="no-hide-descendants"
      className="items-center justify-center"
      style={
        dark
          ? undefined
          : {
              width: props.size,
              height: props.size,
              borderRadius: props.size * 0.22,
              backgroundColor: YELLOW,
            }
      }
    >
      <T3Wordmark
        color={dark ? YELLOW : INK}
        height={Math.round(props.size * (dark ? 0.8 : 0.7))}
      />
    </View>
  );
}
