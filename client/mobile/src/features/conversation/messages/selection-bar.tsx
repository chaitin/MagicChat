import { View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { useXGUITheme, XGUIButton } from "@/xgui"
import { useMessageActions } from "./use-sdk-message-actions"

export function SelectionBar({
  actions,
}: {
  actions: Pick<ReturnType<typeof useMessageActions>, "selection" | "cancelSelection" | "forwardSelected">
}) {
  const { colors } = useXGUITheme()
  const selectedCount = actions.selection?.selected.size ?? 0
  return actions.selection ? (
    <View style={{ backgroundColor: colors.background1, padding: 10, gap: 6 }}>
      <Text style={{ textAlign: "center", color: colors.textSecondary, fontSize: 13 }}>
        已选 {selectedCount} / 50 条
      </Text>
      <View style={{ flexDirection: "row", justifyContent: "space-around" }}>
        <XGUIButton size="mini" variant="secondary" onPress={actions.cancelSelection}>
          取消
        </XGUIButton>
        <XGUIButton size="mini" disabled={!selectedCount} onPress={() => actions.forwardSelected("separate")}>
          逐条转发
        </XGUIButton>
        <XGUIButton
          size="mini"
          disabled={selectedCount < 2}
          onPress={() => actions.forwardSelected("merged")}
        >
          合并转发
        </XGUIButton>
      </View>
    </View>
  ) : null
}
