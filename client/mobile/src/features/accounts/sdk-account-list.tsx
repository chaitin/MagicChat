import { useState } from "react"
import { Modal } from "react-native"
import { AccountManagementView } from "@/features/accounts/account-management-view"
import type { AccountListItem } from "@/features/accounts/account-management-model"
import { XGUIDialog } from "@/xgui"

export function SDKAccountList({
  items,
  busy,
  onBack,
  onAdd,
  onSwitch,
  onRetryLogin,
  onRemove,
  onRequestLogout,
  inline = false,
  error = "",
}: {
  inline?: boolean
  error?: string
  items: AccountListItem[]
  busy: boolean
  onBack: () => void
  onAdd: () => void
  onSwitch: (key: string) => void
  onRetryLogin?: () => void
  onRemove?: (key: string) => void
  onRequestLogout?: (key: string) => void
}) {
  const [candidate, setCandidate] = useState<string | null>(null)
  const row = items.find((item) => item.accountId === candidate)
  const back = () => {
    if (!busy) onBack()
  }
  const view = (
    <AccountManagementView
      displayedItems={items}
      globallyBusy={busy}
      busyAccountId={null}
      actionError={error}
      onRetry={onRetryLogin}
      retryLabel="重新登录此账号"
      onBack={back}
      onAdd={onAdd}
      removeLabel={onRequestLogout ? "登出" : "移除"}
      onRemove={onRequestLogout ?? setCandidate}
      handleAccountPress={(key) => {
        if (!busy && items.some((item) => item.accountId === key && !item.isCurrent)) onSwitch(key)
      }}
    >
      {row ? (
        <XGUIDialog
          open
          dismissible
          title="移除本机登录？"
          description={
            "将移除「" +
            row.email +
            "」在本机的登录。" +
            (row.isCurrent ? "当前连接将关闭。" : "") +
            "不会注销账号、撤销服务端会话或清除本地消息和草稿。"
          }
          onOpenChange={(open) => {
            if (!open) setCandidate(null)
          }}
          actions={[
            { label: "取消", onPress: () => setCandidate(null) },
            {
              label: "确认移除",
              variant: "destructive",
              disabled: busy,
              onPress: () => {
                setCandidate(null)
                onRemove?.(row.accountId)
              },
            },
          ]}
        />
      ) : null}
    </AccountManagementView>
  )
  return inline ? (
    view
  ) : (
    <Modal visible onRequestClose={back}>
      {view}
    </Modal>
  )
}
