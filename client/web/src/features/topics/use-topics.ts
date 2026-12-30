import { useMemo } from "react"
import { useSdk } from "@/sdk/context"
import {
  normalizeConversation,
  normalizeTopicDetail,
} from "@/lib/client-api/conversations"
import type { TopicConversationResponse } from "@/lib/client-api/types"

export function useTopics() {
  const sdk = useSdk()
  return useMemo(() => {
    function topics() {
      if (!sdk) throw new Error("请在聊天主窗口操作")
      return sdk.client.topics
    }
    function conversation(data: TopicConversationResponse) {
      return normalizeConversation(data.conversation)
    }
    return {
      async getConversationTopic(id: string) {
        const data = await topics().get(id)
        return normalizeTopicDetail({
          can_archive: data.canArchive,
          can_participate: data.canParticipate,
          conversation: data.conversation,
          parent_conversation: data.parentConversation,
          source_message: data.sourceMessage,
        })
      },
      async listConversationTopics(
        parentId: string,
        options: { cursor?: string; limit: number }
      ) {
        const page = await topics().list({ parentId, ...options })
        return {
          topics: page.items.map(normalizeConversation),
          nextCursor: page.nextCursor,
        }
      },
      async createConversationTopic(id: string, messageId: string) {
        const data = await topics().create(id, messageId)
        return {
          conversation: conversation(data),
          created: Boolean(data.created),
        }
      },
      archiveConversationTopic: async (id: string) =>
        topics().archive(id).then(conversation),
      participateConversationTopic: async (id: string) =>
        topics().participate(id).then(conversation),
    }
  }, [sdk])
}
