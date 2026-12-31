import { View } from "react-native";
import {
  ArrowUpRight,
  FileText,
  Table2,
  Presentation,
  FileCode2,
  FileType2,
  Workflow,
  Video,
  Phone,
} from "@/components/icons/integration-icons";
import { Text } from "@/components/mi-sans-text";
import { useXGUITheme } from "@/xgui";
import type { ResourceCardPresentation } from "../../../shared/resource-card";
const icons = {
  document: FileText,
  table: Table2,
  slides: Presentation,
  markdown: FileCode2,
  pdf: FileType2,
  diagram: Workflow,
  video: Video,
  phone: Phone,
};
export function ResourceCardContent({
  title,
  presentation,
}: {
  title: string;
  presentation: ResourceCardPresentation;
}) {
  const { colors } = useXGUITheme();
  const tone =
    presentation.tone === "neutral"
      ? colors.textSecondary
      : presentation.tone === "green"
        ? colors.brand
        : colors[presentation.tone];
  const Icon = icons[presentation.icon];
  return (
    <View style={{ width: "100%", gap: 12, padding: 12, borderWidth: 1, borderColor: colors.separator, borderRadius: 12, backgroundColor: colors.background2 }}>
      <View style={{ flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
        <View
          style={{
            height: 48,
            width: 48,
            flexShrink: 0,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View
            style={{
              position: "absolute",
              width: 48,
              height: 48,
              borderRadius: 12,
              backgroundColor: tone,
              opacity: 0.1,
            }}
          />
          <Icon size={24} color={tone} strokeWidth={1.6} />
        </View>
        <View style={{ flex: 1, minWidth: 0, paddingTop: 2, gap: 4 }}>
          <Text
            numberOfLines={2}
            style={{
              color: colors.textPrimary,
              fontSize: 14,
              fontWeight: "600",
              lineHeight: 20,
            }}
          >
            {title}
          </Text>
          <Text
            numberOfLines={2}
            style={{
              color: colors.textSecondary,
              fontSize: 12,
              lineHeight: 17,
            }}
          >
            {presentation.label !== title
              ? presentation.label
              : presentation.detail}
          </Text>
        </View>
      </View>
      {!!presentation.detail && presentation.label !== title && (
        <Text
          numberOfLines={2}
          style={{ fontSize: 12, lineHeight: 19, color: colors.textSecondary }}
        >
          {presentation.detail}
        </Text>
      )}
      <View
        style={{
          borderTopWidth: 1,
          borderColor: colors.separator,
          paddingTop: 10,
          flexDirection: "row",
          justifyContent: "space-between",
          gap: 8,
          alignItems: "center",
        }}
      >
        <Text
          style={{
            fontSize: 10,
            fontWeight: "500",
            letterSpacing: 0.4,
            color: colors.textSecondary,
          }}
        >
          {presentation.badge}
        </Text>
        {!!presentation.action && (
          <View style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
            <Text style={{ fontSize: 12, color: colors.textSecondary }}>
              {presentation.action}
            </Text>
            <ArrowUpRight
              size={14}
              color={colors.textSecondary}
              strokeWidth={1.6}
            />
          </View>
        )}
      </View>
    </View>
  );
}
