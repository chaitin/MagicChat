import { type ComponentProps, type ReactNode } from "react"
import { FlatList, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { ContentState } from "@/components/feedback/content-state"
import { AppHeader } from "@/components/navigation/app-header"
import { presentChatRecordMessages } from "@/features/chat-records/chat-record-model"
import { MessageBubble } from "@/features/conversation/messages/message-bubble"
import { useXGUITheme } from "@/xgui"

const ignoreAction = () => {}

type RecordProps = Pick<ComponentProps<typeof MessageBubble>,
  "currentUserId" | "resolveMentionLabel" | "resourceStates" | "server" | "onOpenRecord" |
  "onImagePress" | "onVideoPress" | "onMentionPress" | "onMessageLongPress" | "onResourceError" |
  "onResourcePress" | "onVoiceResourcePress" | "readOnlyCopy"
>

export function ChatRecordView({ items, goBack, children, onVisible, ...bubble }: RecordProps & {
  items: ReturnType<typeof presentChatRecordMessages> | null
  goBack: () => void
  onVisible: (ids: ReadonlySet<string>) => void
  children?: ReactNode
}) {
  const { colors } = useXGUITheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={{ backgroundColor: colors.background0, flex: 1 }}>
      <AppHeader onBackPress={goBack} title="聊天记录" />
      {!items ? <ContentState message="聊天记录已失效，请返回后重新打开。" /> : (
        <FlatList
          contentContainerStyle={{ flexGrow: 1, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 12) }}
          data={items}
          initialNumToRender={12}
          ItemSeparatorComponent={MessageSeparator}
          keyExtractor={(item) => item.message.id}
          onViewableItemsChanged={({ viewableItems, changed }) => {
            if (!changed.some(({ item }) => item.message.body.type === "sticker")) return
            const ids = new Set<string>()
            for (const { item } of viewableItems) {
              if (item.message.body.type === "sticker") ids.add(item.message.id)
            }
            onVisible(ids)
          }}
          ListEmptyComponent={<ContentState message="暂无聊天记录" />}
          renderItem={({ item }) => (
            <MessageBubble
              {...bubble}
              avatarType={item.senderType}
              canAddReaction={false}
              canCreateTopic={false}
              canRespondToChoice={false}
              message={item.message}
              messageActionsEnabled={false}
              onAvatarPress={ignoreAction}
              onOpenTopic={ignoreAction}
            />
          )}
          style={{ flex: 1 }}
        />
      )}
      {children}
    </View>
  )
}

function MessageSeparator() { return <View style={{ height: 20 }} /> }
