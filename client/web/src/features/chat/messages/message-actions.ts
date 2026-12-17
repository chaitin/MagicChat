import type { ClientMessage } from "@/lib/client-data-api"

type ActionMessage = Pick<
  ClientMessage,
  "body" | "deliveryStatus" | "virtualType"
>

export function hasRemoteMessage(message: ActionMessage) {
  return !message.deliveryStatus && message.virtualType !== "topic_source"
}

export function isMessageForwardable(message: ActionMessage) {
  return (
    hasRemoteMessage(message) &&
    message.body.type !== "revoked" &&
    message.body.type !== "unsupported" &&
    message.body.type !== "system_event" &&
    message.body.type !== "choice"
  )
}
