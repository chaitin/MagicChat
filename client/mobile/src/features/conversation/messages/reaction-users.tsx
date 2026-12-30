import { useEffect, useState } from "react"
import { FlatList, Modal, View } from "react-native"
import { AppHeader } from "@/components/navigation/app-header"
import { ContentState } from "@/components/feedback/content-state"
import type { EntityReference } from "@/domain/entities/entity-profile"
import { XGUIListItem, useXGUITheme } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"

type API = SDKSession["client"]["messages"]
export function ReactionUsers({
  api,
  account,
  conversationId,
  id,
  text,
  onClose,
  onOpen,
}: {
  api: API
  account: SDKSession["account"]
  conversationId: string
  id: string
  text: string
  onClose: () => void
  onOpen: (entity: EntityReference) => void
}) {
  const { colors } = useXGUITheme()
  const [users, setUsers] = useState<Awaited<ReturnType<API["listReactionUsers"]>> | null>()
  useEffect(() => {
    const cancel = new AbortController()
    void api.listReactionUsers(conversationId, id, text, { signal: cancel.signal }).then(
      (rows) => {
        if (!cancel.signal.aborted) setUsers(rows)
      },
      () => {
        if (!cancel.signal.aborted) setUsers(null)
      },
    )
    return () => cancel.abort()
  }, [api, conversationId, id, text])
  return (
    <Modal visible onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.background0 }}>
        <AppHeader title={text + " 回应人员"} onBackPress={onClose} />
        {users ? (
          <FlatList
            data={users}
            keyExtractor={(u) => (u.type ?? "user") + ":" + u.id}
            ListEmptyComponent={<ContentState message="暂无回应" />}
            renderItem={({ item, index }) => {
              const type = item.type ?? "user"
              const self = type === "user" && item.id.toLowerCase() === account.userId.toLowerCase()
              const profile = item.profile?.id === item.id && item.profile.type === type ? item.profile : null
              return (
                <XGUIListItem
                  title={self ? account.user.nickname?.trim() || account.user.name?.trim() || "我"
                    : profile?.nickname?.trim() || profile?.name || item.name || "未命名"}
                  separator={index > 0}
                  description={type === "app" ? "应用" : undefined}
                  onPress={() => onOpen({ type, id: item.id })}
                />
              )
            }}
          />
        ) : (
          <ContentState
            loading={users === undefined}
            message={users === undefined ? "正在读取回应人员" : "无法读取回应人员，请返回后重试。"}
          />
        )}
      </View>
    </Modal>
  )
}
