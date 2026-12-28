import * as Clipboard from "expo-clipboard"
import { useState } from "react"
import { useRouter } from "expo-router"
import { buildEntityDetailHref } from "@/navigation/entity-details"
import type { ClientConversation } from "@/core/models"
import type { EntityReference } from "@/domain/entities/entity-profile"
import {
  formatClientMessageBodySummary,
  type PresentedMessage,
  type MessageMentionLabelResolver,
} from "@/domain/messages/message-presenter"
import { useXGUIToast, XGUIActionSheet } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { SDKDirectory } from "@/features/contacts/directory/directory-screen"

// 不复用可发送页面的长按菜单，定位和转发记录只允许复制当前仍能看到的内容。
export function useReadOnlyActions(
  session: SDKSession,
  messages: PresentedMessage[],
  resolve: MessageMentionLabelResolver,
  onNavigate: (card: ClientConversation) => void,
  routed = false,
) {
  const router = useRouter()
  const toast = useXGUIToast()
  const copied = (ok: boolean) =>
    toast.show({ message: ok ? "已复制" : "复制失败", type: "text", modal: false, duration: 1000 })
  const [entity, setEntity] = useState<EntityReference | null>(null)
  const [copyId, setCopyId] = useState("")
  const target = messages.find((message) => message.id === copyId && message.body.type !== "revoked")
  const text = target && target.body.type !== "sticker" ? formatClientMessageBodySummary(target.body, resolve) : ""
  return {
    openEntity: (ref: EntityReference) => (routed ? router.push(buildEntityDetailHref(ref)) : setEntity(ref)),
    onLongPress: (message: PresentedMessage) => {
      if (message.body.type !== "sticker") setCopyId(message.id)
    },
    dialogs: (
      <>
        {entity ? (
          <SDKDirectory
            session={session}
            entity={entity}
            onClose={() => setEntity(null)}
            onConversation={onNavigate}
          />
        ) : null}
        {text ? (
          <XGUIActionSheet
            open
            title="消息操作"
            description={text}
            descriptionNumberOfLines={2}
            onOpenChange={(value) => {
              if (!value) setCopyId("")
            }}
            actions={[
              {
                label: "复制",
                deferUntilClosed: false,
                onPress: () => {
                  void Clipboard.setStringAsync(text).then(copied, () => copied(false))
                },
              },
            ]}
          />
        ) : null}
      </>
    ),
  }
}
