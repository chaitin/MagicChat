import { useEffect, useState } from "react";
import { Animated, Easing, Platform, StyleSheet, Text, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useXGUITheme } from "@/xgui";

/** Match the remote meeting page while native/WebView transport initializes. */
export function MeetingLoadingState() {
  const { colors } = useXGUITheme();
  const [rotation] = useState(() => new Animated.Value(0));
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    if (reducedMotion) {
      rotation.setValue(0);
      return;
    }
    const phase = (Date.now() % 800) / 800;
    rotation.setValue(phase);
    const animation = Animated.loop(
      Animated.timing(rotation, {
        toValue: phase + 1,
        duration: 800,
        easing: Easing.linear,
          useNativeDriver: Platform.OS !== "web",
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [reducedMotion, rotation]);
  return (
    <View
      style={styles.container}
      accessibilityRole="progressbar"
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy: true }}
    >
      <Animated.View
        accessibilityElementsHidden
        style={[
          styles.spinner,
          {
            transform: [
              {
                rotate: rotation.interpolate({
                  inputRange: [0, 1],
                  outputRange: ["0deg", "360deg"],
                }),
              },
            ],
          },
        ]}
      />
      <Text style={[styles.label, { color: colors.textSecondary }]}>
        正在加载会议…
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  spinner: {
    width: 22,
    height: 22,
    borderWidth: 2,
    borderRadius: 11,
    borderColor: "rgba(136,136,136,0.267)",
    borderTopColor: "#0d9488",
  },
  label: { fontSize: 13, lineHeight: 18, textAlign: "center", includeFontPadding: false },
});
