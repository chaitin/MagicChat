import { type ReactNode } from "react"
import { ScrollView, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { AppAvatar } from "@/components/avatar/app-avatar"
import { ContentState } from "@/components/feedback/content-state"
import { AppHeader } from "@/components/navigation/app-header"
import type { AccountListItem } from "@/features/accounts/account-management-model"
import { XGUIButton, XGUIList, XGUIListItem, useXGUITheme } from "@/xgui"

export function AccountManagementView({
  displayedItems, globallyBusy, busyAccountId, currentAvatar, logoutAvatarSnapshot,
  actionError, onRetry, retryLabel = "重试", onBack, onAdd, handleAccountPress, onRemove, removeLabel = "登出", children,
}: {
  displayedItems: AccountListItem[]
  globallyBusy: boolean
  busyAccountId: string | null
  currentAvatar?: string
  logoutAvatarSnapshot?: { accountId: string; avatar: string } | null
  actionError: string
  onRetry?: () => void
  retryLabel?: string
  onBack: () => void
  onAdd: () => void
  handleAccountPress: (id: string) => void
  onRemove: (id: string) => void
  removeLabel?: "登出" | "移除"
  children?: ReactNode
}) {
  const { colors } = useXGUITheme()
  return (
    <View style={{ backgroundColor: colors.background0, flex: 1 }}>
      <AppHeader onBackPress={onBack} title="账号管理" />
      {actionError ? (
        <View style={{ gap: 7, paddingHorizontal: 18, paddingVertical: 7 }}>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, fontSize: 15, lineHeight: 23 }}>{actionError}</Text>
          {onRetry ? <XGUIButton accessibilityLabel={retryLabel} disabled={globallyBusy || busyAccountId !== null} onPress={onRetry} size="mini" variant="secondary">{retryLabel}</XGUIButton> : null}
        </View>
      ) : null}
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}>
        <View style={{ alignSelf: "center", maxWidth: 440, width: "100%" }}>
          {displayedItems.length ? (
            <View style={{ paddingHorizontal: 18 }}>
              <XGUIList variant="form-radio">
                {displayedItems.map((item, index) => {
                  const loadedAvatar = item.isCurrent ? currentAvatar : ""
                  const logoutAvatar = logoutAvatarSnapshot?.accountId === item.accountId ? logoutAvatarSnapshot.avatar : ""
                  const avatar = item.avatar || loadedAvatar || logoutAvatar
                  const disabled = globallyBusy || busyAccountId !== null
                  return (
                    <XGUIListItem
                      accessibilityLabel={item.accessibilityLabel}
                      description={item.target.url}
                      disabled={disabled}
                      key={item.accountId}
                      leading={<AppAvatar accessibilityLabel={`${item.name}头像`} avatar={avatar} entityId={item.target.userId} server={item.target} size={44} type="user" />}
                      minHeight={72}
                      onPress={() => handleAccountPress(item.accountId)}
                      separator={index > 0}
                      title={item.email}
                      trailing={(
                        <View style={{ flexDirection: "row", gap: 7 }}>
                          <XGUIButton
                            accessibilityLabel={item.isCurrent ? `当前账号${item.email}` : `切换到账号${item.email}`}
                            accessibilityState={{ busy: busyAccountId === item.accountId, disabled: disabled || item.isCurrent }}
                            disabled={disabled || item.isCurrent}
                            loading={!item.isCurrent && busyAccountId === item.accountId}
                            hitSlop={{ bottom: 8, left: 4, right: 4, top: 8 }}
                            onPress={() => handleAccountPress(item.accountId)}
                            size="xmini"
                            style={{ minHeight: 28, paddingHorizontal: 8 }}
                            textStyle={{ fontSize: 12, lineHeight: 16 }}
                          >
                            {item.isCurrent ? "当前" : "切换"}
                          </XGUIButton>
                          <XGUIButton
                            accessibilityLabel={`${removeLabel}账号${item.email}`}
                            accessibilityState={{ busy: busyAccountId === item.accountId, disabled }}
                            disabled={disabled}
                            loading={busyAccountId === item.accountId}
                            hitSlop={{ bottom: 8, left: 4, right: 4, top: 8 }}
                            onPress={() => onRemove(item.accountId)}
                            size="xmini"
                            style={{ minHeight: 28, paddingHorizontal: 8 }}
                            textStyle={{ fontSize: 12, lineHeight: 16 }}
                            variant="danger"
                          >
                            {removeLabel}
                          </XGUIButton>
                        </View>
                      )}
                    />
                  )
                })}
              </XGUIList>
            </View>
          ) : (
            <ContentState message="本机还没有账号" />
          )}
          <View style={{ padding: 18 }}>
            <XGUIButton accessibilityLabel="添加账号" disabled={globallyBusy || busyAccountId !== null} onPress={onAdd} textStyle={{ fontSize: 16 }} variant="secondary">
              添加账号
            </XGUIButton>
          </View>
        </View>
      </ScrollView>
      {children}
    </View>
  )
}
