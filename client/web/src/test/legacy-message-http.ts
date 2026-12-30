// 仅用于旧协议契约测试。生产聊天的发送、转发和历史读取由 SDK 负责。
import {
  ClientDataRequestError,
  createRequestError,
  readJson,
} from "@/lib/client-api/core"
import type {
  ClientDataFetch,
  ClientDataSuccessEnvelope,
  ClientDataErrorEnvelope,
  ForwardConversationMessagesResponse,
  ListConversationMessagesResponse,
  CreateMessageResponse,
  ListConversationMessagesOptions,
  SendConversationTextMessageInput,
  SendConversationMarkdownMessageInput,
  SendConversationLinkMessageInput,
  SendConversationCardMessageInput,
  SendConversationChartMessageInput,
  SendConversationEntityCardMessageInput,
  SendConversationFileMessageInput,
  SendConversationImageMessageInput,
  SendConversationVideoMessageInput,
  ForwardConversationMessagesInput,
  ForwardConversationMessagesResult,
} from "@/lib/client-api/types"
import {
  normalizeMessage,
  normalizeMessagePage,
} from "@/lib/client-api/message-normalizers"

export async function listConversationMessages(
  conversationId: string,
  options: ListConversationMessagesOptions = {},
  fetcher: ClientDataFetch = fetch
) {
  const searchParams = new URLSearchParams()
  searchParams.set("limit", String(options.limit ?? 20))
  if (options.beforeSeq !== undefined) {
    searchParams.set("before_seq", String(options.beforeSeq))
  }
  if (options.afterSeq !== undefined) {
    searchParams.set("after_seq", String(options.afterSeq))
  }

  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(
      conversationId
    )}/messages?${searchParams.toString()}`,
    {
      credentials: "include",
      method: "GET",
    }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ListConversationMessagesResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "加载消息失败")
  }

  const data = (
    payload as
      ClientDataSuccessEnvelope<ListConversationMessagesResponse> | undefined
  )?.data

  if (!data?.messages || !data.page) {
    throw new ClientDataRequestError("消息列表响应格式不正确")
  }

  return {
    messages: data.messages.map(normalizeMessage),
    page: normalizeMessagePage(data.page),
  }
}

export async function forwardConversationMessages(
  sourceConversationId: string,
  input: ForwardConversationMessagesInput,
  fetcher: ClientDataFetch = fetch
): Promise<ForwardConversationMessagesResult> {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(sourceConversationId)}/messages/forward`,
    {
      body: JSON.stringify({
        client_forward_id: input.clientForwardId,
        message_ids: input.messageIds,
        mode: input.mode,
        target_conversation_ids: input.targetConversationIds,
      }),
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  )
  const payload = await readJson<
    | ClientDataErrorEnvelope
    | ClientDataSuccessEnvelope<ForwardConversationMessagesResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "转发消息失败")
  }

  const data = (
    payload as
      ClientDataSuccessEnvelope<ForwardConversationMessagesResponse> | undefined
  )?.data
  if (
    typeof data?.sent_count !== "number" ||
    typeof data.failed_count !== "number" ||
    !Array.isArray(data.results)
  ) {
    throw new ClientDataRequestError("转发消息响应格式不正确")
  }

  return {
    failedCount: data.failed_count,
    results: data.results.map((result) => {
      if (
        !result.conversation_id ||
        (result.status !== "sent" && result.status !== "failed")
      ) {
        throw new ClientDataRequestError("转发消息响应格式不正确")
      }

      if (result.status === "sent") {
        if (!Array.isArray(result.messages)) {
          throw new ClientDataRequestError("转发消息响应格式不正确")
        }
        return {
          conversationId: result.conversation_id,
          messages: result.messages.map(normalizeMessage),
          status: "sent" as const,
        }
      }

      if (!result.error?.code || !result.error.message) {
        throw new ClientDataRequestError("转发消息响应格式不正确")
      }
      return {
        conversationId: result.conversation_id,
        error: {
          code: result.error.code,
          message: result.error.message,
        },
        messages: [],
        status: "failed" as const,
      }
    }),
    sentCount: data.sent_count,
  }
}

export async function sendConversationTextMessage(
  conversationId: string,
  input: SendConversationTextMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      body: JSON.stringify({
        client_message_id: input.clientMessageId,
        reply_to_message_id: input.replyToMessageId,
        body: {
          type: "text",
          content: input.content,
        },
      }),
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送消息失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationMarkdownMessage(
  conversationId: string,
  input: SendConversationMarkdownMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      body: JSON.stringify({
        client_message_id: input.clientMessageId,
        reply_to_message_id: input.replyToMessageId,
        body: {
          type: "markdown",
          content: input.content,
        },
      }),
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送富文本消息失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationLinkMessage(
  conversationId: string,
  input: SendConversationLinkMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      body: JSON.stringify({
        client_message_id: input.clientMessageId,
        reply_to_message_id: input.replyToMessageId,
        body: {
          type: "link",
          url: input.url,
        },
      }),
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送链接失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationCardMessage(
  conversationId: string,
  input: SendConversationCardMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      body: JSON.stringify({
        client_message_id: input.clientMessageId,
        reply_to_message_id: input.replyToMessageId,
        body: {
          description: input.description,
          title: input.title,
          type: "card",
          url: input.url,
        },
      }),
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送卡片失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationChartMessage(
  conversationId: string,
  input: SendConversationChartMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      body: JSON.stringify({
        client_message_id: input.clientMessageId,
        reply_to_message_id: input.replyToMessageId,
        body: {
          chart_type: input.chart.chartType,
          data: input.chart.data,
          description: input.chart.description,
          title: input.chart.title,
          type: "chart",
        },
      }),
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送图表失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationEntityCardMessage(
  conversationId: string,
  input: SendConversationEntityCardMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      body: JSON.stringify({
        client_message_id: input.clientMessageId,
        reply_to_message_id: input.replyToMessageId,
        body: {
          entity_id: input.entityId,
          entity_type: input.entityType,
          type: "entity_card",
        },
      }),
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送对象卡片失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationFileMessage(
  conversationId: string,
  input: SendConversationFileMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const formData = new FormData()
  formData.set("client_message_id", input.clientMessageId)
  if (input.replyToMessageId) {
    formData.set("reply_to_message_id", input.replyToMessageId)
  }
  formData.set("file", input.file)

  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/files`,
    {
      body: formData,
      credentials: "include",
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送文件失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationImageMessage(
  conversationId: string,
  input: SendConversationImageMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const formData = new FormData()
  formData.set("client_message_id", input.clientMessageId)
  if (input.replyToMessageId) {
    formData.set("reply_to_message_id", input.replyToMessageId)
  }
  const caption = input.caption?.trim() ?? ""
  if (caption) {
    formData.set("caption", caption)
    formData.set("caption_type", input.captionType ?? "text")
  }
  formData.set("image", input.image)

  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/images`,
    {
      body: formData,
      credentials: "include",
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)

  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送图片失败")
  }

  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message

  return normalizeMessage(message)
}

export async function sendConversationVideoMessage(
  conversationId: string,
  input: SendConversationVideoMessageInput,
  fetcher: ClientDataFetch = fetch
) {
  const formData = new FormData()
  formData.set("client_message_id", input.clientMessageId)
  if (input.replyToMessageId) {
    formData.set("reply_to_message_id", input.replyToMessageId)
  }
  const caption = input.caption?.trim() ?? ""
  if (caption) {
    formData.set("caption", caption)
    formData.set("caption_type", input.captionType ?? "text")
  }
  formData.set("video", input.video)

  const response = await fetcher(
    `/api/client/conversations/${encodeURIComponent(conversationId)}/messages/videos`,
    {
      body: formData,
      credentials: "include",
      method: "POST",
    }
  )
  const payload = await readJson<
    ClientDataErrorEnvelope | ClientDataSuccessEnvelope<CreateMessageResponse>
  >(response)
  if (!response.ok || payload?.success === false) {
    throw createRequestError(payload, response, "发送视频失败")
  }
  const message = (
    payload as ClientDataSuccessEnvelope<CreateMessageResponse> | undefined
  )?.data?.message
  return normalizeMessage(message)
}
