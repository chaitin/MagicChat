import { messageContentVersion } from "../../../../shared/message-content-version";
import { uiChoiceView } from "@/core/ui-message";
import { ApiRequestError } from "@/data/api-error";
import { readConfirmedBody } from "@/adapters/sdk/message-body";
import type { ConfirmedMessage } from "@/adapters/sdk/contracts";
import type {
  ClientMessage,
  ClientMessageBody,
  ClientMessageChoiceState,
  ClientMessagePage,
  ClientMessageReaction,
  ClientMessageReactionUser,
  ClientMessageReplyTo,
} from "@/core/models";
import { isMessageChoiceStateValidForBody } from "@/domain/messages/message-choices";

export function normalizeClientMessage(
  value: unknown,
  projected?: ConfirmedMessage["parsedBody"],
): ClientMessage {
  const message = asRecord(value);
  const sender = asRecord(message?.sender);
  const senderType = normalizeSenderType(sender?.type);
  const senderId = asString(sender?.id) ?? "";
  const conversationId = asString(message?.conversation_id);
  const createdAt = asString(message?.created_at);
  const id = asString(message?.id);
  const seq = asNumber(message?.seq);
  const revokedAt = asString(message?.revoked_at);

  if (
    !message ||
    !conversationId ||
    !createdAt ||
    !id ||
    !sender ||
    (senderType !== "system" && !senderId) ||
    seq === undefined
  ) {
    throw new ApiRequestError("消息响应格式不正确");
  }

  const normalized: ClientMessage = {
    body:
      revokedAt || message.revoked === true
        ? { type: "revoked" }
        : !projected
          ? normalizeMessageBodyOrUnsupported(message.body)
          : projected.type !== "unknown"
            ? projected
            : { type: "unsupported" },
    clientMessageId: asString(message.client_message_id) ?? "",
    conversationId,
    createdAt,
    id,
    ...(messageContentVersion(message.content_version) ? { contentVersion: messageContentVersion(message.content_version) } : {}),
    reactionVersion: normalizeReactionVersion(message.reaction_version),
    reactions: normalizeMessageReactions(message.reactions),
    sender: {
      id: senderId,
      type: senderType,
    },
    seq,
  };
  if (normalized.body.type === "unsupported" && asString(message.summary)) normalized.body.summary = asString(message.summary);
  if (message.virtual_type === "topic_source") {
    normalized.virtualType = "topic_source";
  }
  if (normalized.body.type === "ui") normalized.uiChoice = uiChoiceView(message);
  if (normalized.body.type === "sticker") {
    const summary = asString(message.summary)?.trim();
    if (summary?.startsWith("[表情]"))
      normalized.body = { ...normalized.body, summary };
  }
  if (normalized.body.type === "choice") {
    const choice = normalizeMessageChoiceState(message.choice);
    if (!isMessageChoiceStateValidForBody(normalized.body, choice)) {
      throw new ApiRequestError("选择消息状态与选项不匹配");
    }
    normalized.choice = choice;
  }
  const delegatedBy = normalizeDelegatedBy(message.delegated_by);
  const replyTo = normalizeReplyTo(message.reply_to);
  const replyToMessageId = asString(message.reply_to_message_id);
  const topic = normalizeMessageTopic(message.topic);

  if (delegatedBy) {
    normalized.delegatedBy = delegatedBy;
  }
  if (replyTo) {
    normalized.replyTo = replyTo;
  }
  if (replyToMessageId) {
    normalized.replyToMessageId = replyToMessageId;
  }
  if (topic) {
    normalized.topic = topic;
  }
  if (revokedAt) {
    normalized.revokedAt = revokedAt;
    const revokedByUserId = asString(message.revoked_by_user_id);
    if (revokedByUserId) {
      normalized.revokedByUserId = revokedByUserId;
    }
  }

  return normalized;
}

export function normalizeReactionVersion(value: unknown) {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new ApiRequestError("消息表情版本格式不正确");
  }
  return value as number;
}

export function normalizeMessageReactions(
  value: unknown,
): ClientMessageReaction[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new ApiRequestError("消息表情响应格式不正确");
  }

  return value.map((candidate) => {
    const reaction = asRecord(candidate);
    const count = asNumber(reaction?.count);
    const text = asString(reaction?.text);
    const reactedByMe = reaction?.reacted_by_me;
    if (
      !reaction ||
      !text ||
      !Number.isSafeInteger(count) ||
      (count ?? 0) <= 0 ||
      (reactedByMe !== undefined && typeof reactedByMe !== "boolean")
    ) {
      throw new ApiRequestError("消息表情响应格式不正确");
    }

    return {
      count: count!,
      reactedByMe: Boolean(reactedByMe),
      text,
      users: normalizeMessageReactionUsers(reaction.users),
    };
  });
}

export function normalizeMessageReactionUsers(
  value: unknown,
): ClientMessageReactionUser[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new ApiRequestError("消息表情参与者响应格式不正确");
  }

  return value.map((candidate) => {
    const user = asRecord(candidate);
    const id = asString(user?.id)?.trim();
    const name = asString(user?.name)?.trim() ?? "";
    if (!user || !id) {
      throw new ApiRequestError("消息表情参与者响应格式不正确");
    }
    return {
      id,
      name,
      ...(user.type === "app" ? { type: "app" as const } : {}),
    };
  });
}

export function normalizeMessageChoiceState(
  value: unknown,
): ClientMessageChoiceState {
  const choice = asRecord(value);
  const myOptionIdsValue = choice?.my_option_ids;
  const myOptionIds = myOptionIdsValue === null ? [] : myOptionIdsValue;
  const responseCount = asNumber(choice?.response_count);
  if (
    !choice ||
    !Number.isSafeInteger(responseCount) ||
    (responseCount ?? -1) < 0 ||
    !Array.isArray(myOptionIds) ||
    !myOptionIds.every((id) => typeof id === "string" && id.length > 0) ||
    new Set(myOptionIds).size !== myOptionIds.length ||
    !Array.isArray(choice.options)
  ) {
    throw new ApiRequestError("选择消息状态响应格式不正确");
  }

  const options = choice.options.map((candidate) => {
    const option = asRecord(candidate);
    const id = asString(option?.id);
    const optionResponseCount = asNumber(option?.response_count);
    if (
      !option ||
      !id ||
      !Number.isSafeInteger(optionResponseCount) ||
      (optionResponseCount ?? -1) < 0
    ) {
      throw new ApiRequestError("选择消息状态响应格式不正确");
    }
    return { id, responseCount: optionResponseCount! };
  });
  if (new Set(options.map((option) => option.id)).size !== options.length) {
    throw new ApiRequestError("选择消息状态响应格式不正确");
  }

  return {
    myOptionIds: [...myOptionIds],
    options,
    responseCount: responseCount!,
  };
}

function normalizeMessageTopic(
  value: unknown,
): ClientMessage["topic"] | undefined {
  if (value === undefined || value === null) return undefined;

  const topic = asRecord(value);
  const conversationId = asString(topic?.conversation_id);
  const replies = Array.isArray(topic?.recent_replies)
    ? topic.recent_replies
    : [];
  if (!topic || !conversationId) {
    throw new ApiRequestError("消息话题信息响应格式不正确");
  }

  return {
    archived: Boolean(topic.archived),
    conversationId,
    recentReplies: replies.map((value) => {
      const reply = asRecord(value);
      const sender = asRecord(reply?.sender);
      const createdAt = asString(reply?.created_at);
      const id = asString(reply?.id);
      const senderId = asString(sender?.id);
      const senderType = asString(sender?.type);
      const summary = asString(reply?.summary);
      if (
        !reply ||
        !createdAt ||
        !id ||
        !senderId ||
        (senderType !== "user" && senderType !== "app") ||
        summary === undefined
      ) {
        throw new ApiRequestError("话题回复摘要响应格式不正确");
      }

      return {
        createdAt,
        id,
        sender: { id: senderId, type: senderType },
        summary,
      };
    }),
  };
}

export function normalizeClientMessagePage(value: unknown): ClientMessagePage {
  const page = asRecord(value);
  const limit = asNumber(page?.limit);
  const newestSeq = asNumber(page?.newest_seq);
  const oldestSeq = asNumber(page?.oldest_seq);

  if (
    !page ||
    limit === undefined ||
    newestSeq === undefined ||
    oldestSeq === undefined
  ) {
    throw new ApiRequestError("消息列表响应格式不正确");
  }

  return {
    hasMoreAfter: Boolean(page.has_more_after),
    hasMoreBefore: Boolean(page.has_more_before),
    limit,
    newestSeq,
    oldestSeq,
  };
}

export function normalizeClientMessageBody(value: unknown): ClientMessageBody {
  return normalizeMessageBodyOrUnsupported(value);
}

function normalizeMessageBodyOrUnsupported(value: unknown): ClientMessageBody {
  return readConfirmedBody(value) ?? { type: "unsupported" };
}

function normalizeDelegatedBy(value: unknown) {
  if (value === undefined || value === null) return undefined;
  const delegated = asRecord(value);
  const id = asString(delegated?.id);
  const name = asString(delegated?.name);
  const type = asString(delegated?.type);
  if (!delegated || !id || !name || (type !== "user" && type !== "app")) {
    throw new ApiRequestError("消息代发信息响应格式不正确");
  }
  return { id, name, type: type as "user" | "app" };
}

export function normalizeClientMessageReply(
  value: unknown,
): ClientMessageReplyTo | undefined {
  return normalizeReplyTo(value);
}

function normalizeReplyTo(value: unknown): ClientMessageReplyTo | undefined {
  if (value === undefined || value === null) return undefined;
  const reply = asRecord(value);
  const sender = asRecord(reply?.sender);
  const id = asString(reply?.id);
  const senderId = asString(sender?.id) ?? "";
  const senderName = asString(sender?.name) ?? "";
  const senderType = normalizeSenderType(sender?.type);
  const seq = asNumber(reply?.seq);
  const summary = asString(reply?.summary);
  if (
    !reply ||
    !sender ||
    !id ||
    (senderType !== "system" && !senderId) ||
    seq === undefined ||
    summary === undefined
  ) {
    throw new ApiRequestError("消息引用信息响应格式不正确");
  }
  return {
    id,
    sender: { id: senderId, name: senderName, type: senderType },
    seq,
    summary,
  };
}

function normalizeSenderType(value: unknown): "user" | "app" | "system" {
  return value === "app" || value === "system" ? value : "user";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}
