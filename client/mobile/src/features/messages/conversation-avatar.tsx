import { StyleSheet, View } from "react-native"
import { useContext, useEffect, useState } from "react"
import { AvatarDetails } from "@/components/avatar/avatar-source"

import { AppAvatar } from "@/components/avatar/app-avatar"
import type { ClientConversation } from "@/core/models"
import type { ServerTarget } from "@/core/server-target"
import { getConversationAvatarName, getConversationAvatarType, type ConversationAvatarType } from "@/domain/conversations/conversation-avatar"
import { XGUIBadge, useXGUITheme } from "@/xgui"

export function ConversationAvatar({ conversation, server, surroundingBackground, compact = false, size = compact ? 28 : 44 }: { conversation: ClientConversation; server: ServerTarget; surroundingBackground?: string; compact?: boolean; size?: number }) {
  const { colors } = useXGUITheme()
  const avatarName = getConversationAvatarName(conversation)
  const avatarType = getConversationAvatarType(conversation)
  const sourceSender = useTopicSender(conversation)

  return (
    <View style={{ alignItems: "center", height: size, justifyContent: "center", width: size }}>
      <BaseConversationAvatar avatarName={avatarName} avatarType={avatarType} size={compact ? 24 : size} conversation={conversation} server={server} />
      {sourceSender?.id ? (
        <View accessible accessibilityLabel={`话题来源：${sourceSender.name}`} style={[styles.topicSource, compact && styles.compactTopicSource, { backgroundColor: surroundingBackground ?? colors.background2 }]}>
          <AppAvatar entityId={sourceSender.id} avatar={sourceSender.avatar} rounded server={server} size={compact ? 12 : 18} type={sourceSender.type === "app" ? "app" : "user"} />
        </View>
      ) : null}
      {conversation.unreadCount > 0 ? (
        <XGUIBadge
          accessibilityLabel={
            conversation.notificationMuted
              ? "有未读消息"
              : `${conversation.unreadCount} 条未读消息`
          }
          count={conversation.unreadCount}
          dot={conversation.notificationMuted}
          style={[
            styles.unreadBadge,
            conversation.notificationMuted ? styles.unreadDot : null,
          ]}
        />
      ) : null}
    </View>
  )
}

function useTopicSender(conversation:ClientConversation) {
  const source = useContext(AvatarDetails)
  const {id,topic}=conversation
  const {parentConversationId, sourceMessageId, sourceMessageSeq, sourceSender}=topic ?? {}
  const [loaded,setLoaded]=useState<{id:string;sourceId:string;value:typeof sourceSender}>()
  useEffect(()=>{
    if(!source || sourceSender?.id || !sourceMessageId || !parentConversationId || !sourceMessageSeq)return
    const request=new AbortController()
    void source.topicSender(id,parentConversationId,sourceMessageId,sourceMessageSeq,request.signal).then(value=>{
      if(!request.signal.aborted)setLoaded({id,sourceId:sourceMessageId,value})
    }).catch(()=>{})
    return ()=>request.abort()
  },[id,parentConversationId,source,sourceMessageId,sourceMessageSeq,sourceSender?.id])
  return sourceSender?.id ? sourceSender : loaded?.id===id && loaded.sourceId===sourceMessageId ? loaded.value : undefined
}

function BaseConversationAvatar({ avatarName, avatarType, size, conversation, server }: { avatarName: string; avatarType: ConversationAvatarType; size: number; conversation: ClientConversation; server: ServerTarget }) {
  const type = avatarType === "group" ? "group" : avatarType === "app" ? "app" : "user"
  const entityId = type === "group" ? conversation.topic?.parentConversationId ?? conversation.id : conversation.members?.[0]?.id
  return <AppAvatar accessibilityLabel={avatarName} avatar={conversation.avatar} entityId={entityId} members={avatarType === "group" ? conversation.members : []} server={server} size={size} type={type} />
}

const styles = StyleSheet.create({
  topicSource: { borderRadius: 34, bottom: -4, padding: 1, position: "absolute", right: -4, zIndex: 1 },
  compactTopicSource: { padding: 2 },
  unreadBadge: { position: "absolute", right: -7, top: -7, zIndex: 1 },
  unreadDot: { right: -4, top: -4 },
})
