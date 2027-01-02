import { T3_WORDMARK_PATH, WRAPPED_START as START } from "@t3tools/client-runtime/state/wrapped";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";

/** Our ship alone, without a reflection. It is square, at the left edge of the letters' box. */
export function T3Reflection({ width }: { readonly width: number }) {
  const ship = Math.min(300, width - 48);
  return (
    <View style={{ paddingHorizontal: 24 }}>
      <Svg width={ship} height={ship} viewBox="15.5309 37 56.96 56.96">
        <Path d={T3_WORDMARK_PATH} fill={START.accent} />
      </Svg>
    </View>
  );
}
