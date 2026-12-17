import type { ClientCardSendInput } from "./client-data-api"

export function isValidCardSendInput(card: ClientCardSendInput) {
  if (card.type === "entity_card") return Boolean(card.entityId.trim())
  return Boolean(
    card.title.trim() && card.description.trim() && card.url.trim()
  )
}
