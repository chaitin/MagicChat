// eslint-disable-next-line import/no-unresolved
import IconDots from "@tabler/icons-react-native/IconDots"
import { FolderOpen } from "lucide-react-native"
import { View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { APP_HEADER_HEIGHT, AppHeader } from "@/components/navigation/app-header"
import type { ClientConversation } from "@/core/models"
import { XGUIBadge, useXGUITheme } from "@/xgui"

export function ConversationView({
  conversation,
  statusTitle,
  onDetails,
  onFiles,
  unreadOutsideCount = 0,
  onBack,
  children,
}: React.PropsWithChildren<{
  conversation?: ClientConversation | null
  statusTitle?: string
  onDetails?: () => void
  onFiles?: () => void
  unreadOutsideCount?: number
  onBack: () => void
}>) {
  const { colors } = useXGUITheme()
  const insets = useSafeAreaInsets()
  const title =
    conversation?.type === "group"
      ? `${conversation.name}(${conversation.memberCount || conversation.members?.length || 0})`
      : (conversation?.name ?? "对话")
  return (
    <View style={{ backgroundColor: colors.background0, flex: 1 }}>
      <AppHeader
        actions={[
          ...(onFiles
            ? [{ icon: FolderOpen, iconColor: colors.textPrimary, label: "聊天文件", onPress: onFiles }]
            : []),
          ...(onDetails
            ? [
                {
                  icon: IconDots,
                  iconColor: colors.textPrimary,
                  label: "查看对话详情",
                  onPress: onDetails,
                  strokeWidth: 2,
                },
              ]
            : []),
        ]}
        backAccessory={
          unreadOutsideCount > 0 ? (
            <XGUIBadge
              accessibilityLabel={`${unreadOutsideCount} 条其他未读消息`}
              backgroundColor={colors.foreground4}
              count={unreadOutsideCount}
              size="large"
              textColor={colors.foreground0Half}
            />
          ) : undefined
        }
        onBackPress={onBack}
        title={statusTitle || title}
      />
      <View style={{ backgroundColor: colors.background1, flex: 1, paddingBottom: insets.bottom }}>
        <KeyboardAwareScreen
          contentBackground={colors.background0}
          edges={[]}
          keyboardVerticalOffset={insets.top + APP_HEADER_HEIGHT}
          scrollable={false}
        >
          {children}
        </KeyboardAwareScreen>
      </View>
    </View>
  )
}
