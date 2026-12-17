import type { Call, Options, JsonObject } from './common/types.js'
import type { HistoryPage, TopicQuery, TopicDetail, TopicSnapshot } from './history.js'

export function topicsAPI(call: Call) {
  return {
    /** 查询当前账号在该话题的最新参与和归档权限，不会自动参与。 */
    get: (conversationId: string, o?: Options) => call<TopicDetail>('topic.get', { conversationId }, o),
    list: (query: TopicQuery, o?: Options) => call<HistoryPage<TopicSnapshot>>('topic.list', query, o),
    create: (conversationId: string, messageId: string, o?: Options) =>
      call<JsonObject>('topic.create', { conversationId, messageId }, o),
    archive: (conversationId: string, o?: Options) =>
      call<JsonObject>('topic.archive', { conversationId }, o),
    participate: (conversationId: string, o?: Options) =>
      call<JsonObject>('topic.participate', { conversationId }, o),
  }
}
