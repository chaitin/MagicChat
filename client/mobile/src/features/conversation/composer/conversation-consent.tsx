import { useState } from "react"
import { ComposerEntry, type ComposerEntryMode } from "@/features/conversation/composer/message-composer"
import { XGUIButton, XGUIDialog } from "@/xgui"

// 独立验证环境的写入授权只在当前会话内生效，不让输入框自行打开已读同步。
export function ConversationConsent({
  canSend,
  disabled,
  inChat,
  live,
  onEnable,
}: {
  canSend: boolean
  disabled: boolean
  inChat: boolean
  live: React.RefObject<boolean>
  onEnable: (mode?: ComposerEntryMode) => void
}) {
  const [requestedMode, setRequestedMode] = useState<ComposerEntryMode | null>(null)
  const [limited, setLimited] = useState(false)
  if ((!inChat || !canSend) && requestedMode) setRequestedMode(null)
  if ((!inChat || canSend) && limited) setLimited(false)
  return canSend ? (
    <>
      <ComposerEntry disabled={disabled} onRequest={setRequestedMode} />
      <XGUIDialog
        open={!!requestedMode}
        title="开启本会话发送与已读？"
        description="开启后，查看新消息会同步已读。只有点击发送才会提交消息，离开会话后恢复只读。"
        onOpenChange={(open) => {
          if (!open) setRequestedMode(null)
        }}
        actions={[
          { label: "保持只读", onPress: () => setRequestedMode(null) },
          {
            label: "开启",
            variant: "primary",
            disabled,
            onPress: () => {
              if (!requestedMode || !inChat || !live.current || disabled) return
              onEnable(requestedMode)
              setRequestedMode(null)
            },
          },
        ]}
      />
    </>
  ) : (
    <>
      <XGUIButton variant="secondary" disabled={disabled} onPress={() => setLimited(true)}>
        开启本会话已读同步
      </XGUIButton>
      <XGUIDialog
        open={limited}
        title="开启已读和受限操作？"
        description="查看消息会同步已读。可将可见消息转发到有权限的会话，或在允许时取消自己的回应。不会开启本会话发言。"
        onOpenChange={setLimited}
        actions={[
          { label: "保持只读", onPress: () => setLimited(false) },
          {
            label: "开启",
            variant: "primary",
            disabled,
            onPress: () => {
              if (limited && inChat && live.current && !disabled && !canSend) onEnable()
              setLimited(false)
            },
          },
        ]}
      />
    </>
  )
}
