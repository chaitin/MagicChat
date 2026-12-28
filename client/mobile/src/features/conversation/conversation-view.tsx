import FolderOpenIcon from "@hugeicons/core-free-icons/dist/esm/FolderOpenIcon"
import MoreHorizontalIcon from "@hugeicons/core-free-icons/dist/esm/MoreHorizontalIcon"
import { Platform, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { APP_HEADER_HEIGHT, AppHeader } from "@/components/navigation/app-header"
import type { ClientConversation } from "@/core/models"
import { XGUIBadge, XGUIButton, useXGUITheme } from "@/xgui"

export function ConversationView({
  conversation,
  selection,
  statusTitle,
  onDetails,
  onFiles,
  unreadOutsideCount = 0,
  onBack,
  children,
}: React.PropsWithChildren<{
  conversation?: ClientConversation | null
  selection?: { count: number; onForward: () => void }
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
        sideWidth={selection ? 104 : undefined}
        headerAction={selection ? (
          <>
            <XGUIButton
              size="mini" variant="secondary" accessibilityLabel="取消" onPress={onBack}
              hitSlop={{ top: 6, bottom: 6 }}
              style={{ width: 48, paddingHorizontal: 6, marginRight: 6, backgroundColor: colors.background2 }}
            >取消</XGUIButton>
            <XGUIButton
              size="mini" accessibilityLabel="转发" disabled={selection.count < 2} onPress={selection.onForward}
              hitSlop={{ top: 6, bottom: 6 }}
              style={{ width: 48, paddingHorizontal: 6 }}
            >转发</XGUIButton>
          </>
        ) : undefined}
        actions={[
          ...(onFiles
            ? [{ icon: FolderOpenIcon, iconColor: colors.textPrimary, label: "聊天文件", onPress: onFiles }]
            : []),
          ...(onDetails
            ? [
                {
                  icon: MoreHorizontalIcon,
                  iconColor: colors.textPrimary,
                  label: "查看对话详情",
                  onPress: onDetails,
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
        title={selection ? `已选 ${selection.count} 条` : statusTitle || title}
      />
      <View style={{ backgroundColor: colors.background1, flex: 1, paddingBottom: insets.bottom }}>
        {Platform.OS === "android" ? (
          // 输入栏按系统键盘的实时高度占位，外层不能再按最终高度缩一次。
          <View style={{ backgroundColor: colors.background0, flex: 1 }}>{children}</View>
        ) : (
          <KeyboardAwareScreen
            contentBackground={colors.background0}
            edges={[]}
            keyboardVerticalOffset={insets.top + APP_HEADER_HEIGHT}
            scrollable={false}
          >
            {children}
          </KeyboardAwareScreen>
        )}
      </View>
    </View>
  )
}
