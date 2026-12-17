import { useMemo } from "react"
import { useSdk } from "@/sdk/context"
import {
  normalizeConversation,
  normalizeTopicDetail,
} from "@/lib/client-api/conversations"
import type { TopicConversationResponse } from "@/lib/client-api/types"
import {
  archiveConversationTopic,
  createConversationTopic,
  getConversationTopic,
  listConversationTopics,
  participateConversationTopic,
} from "@/lib/client-data-api"

export function useTopics() {
  const sdk = useSdk()
  return useMemo(() => {
    if (!sdk) {
      return {
        archiveConversationTopic,
        createConversationTopic,
        getConversationTopic,
        listConversationTopics,
        participateConversationTopic,
      }
    }
    const topics = sdk.client.topics
    function conversation(data: TopicConversationResponse) {
      return normalizeConversation(data.conversation)
    }
    return {
      async getConversationTopic(id: string) {
        const data = await topics.get(id)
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
        const page = await topics.list({ parentId, ...options })
        return {
          topics: page.items.map(normalizeConversation),
          nextCursor: page.nextCursor,
        }
      },
      async createConversationTopic(id: string, messageId: string) {
        const data = await topics.create(id, messageId)
        return {
          conversation: conversation(data),
          created: Boolean(data.created),
        }
      },
      archiveConversationTopic: (id: string) =>
        topics.archive(id).then(conversation),
      participateConversationTopic: (id: string) =>
        topics.participate(id).then(conversation),
    }
  }, [sdk])
}
