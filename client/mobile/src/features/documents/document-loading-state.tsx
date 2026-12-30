import { FileText } from "@/components/icons/integration-icons";
import { StyleSheet, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { Text } from "@/components/mi-sans-text";
import { XGUILoadingIcon, useXGUITheme } from "@/xgui";

export function DocumentLoadingState({
  message = "正在打开文档",
}: {
  message?: string;
}) {
  const { colors } = useXGUITheme();
  const reduceMotion = useReducedMotion();
  return (
    <View
      accessible
      accessibilityLabel={message}
      accessibilityRole="progressbar"
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy: true }}
      style={styles.container}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.icon}
      >
        <View style={[styles.badge, { backgroundColor: colors.brand1 }]}>
          <FileText size={30} color={colors.brand} strokeWidth={1.75} />
        </View>
        {!reduceMotion && (
          <View
            style={[
              styles.spinner,
              {
                backgroundColor: colors.background0,
                borderColor: colors.background0,
              },
            ]}
          >
            <XGUILoadingIcon color={colors.brand} size={16} />
          </View>
        )}
      </View>
      <View style={styles.copy}>
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {message}
        </Text>
        <Text style={[styles.description, { color: colors.textSecondary }]}>
          正在连接 MagicDoc，请稍候
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignSelf: "stretch",
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    padding: 24,
  },
  icon: { width: 64, height: 64 },
  badge: {
    width: 64,
    height: 64,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  spinner: {
    position: "absolute",
    right: -5,
    bottom: -5,
    width: 30,
    height: 30,
    borderWidth: 4,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: { gap: 8, maxWidth: 320, width: "100%" },
  title: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: "500",
    textAlign: "center",
  },
  description: { fontSize: 14, lineHeight: 22, textAlign: "center" },
});
