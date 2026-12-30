import { useEffect, useMemo, useState } from "react"
import type { ClientConversation, ClientConversationMember } from "@/core/models"
import { createMentionCandidates } from "@/features/conversation/composer/mention-model"
import type { SDKClient } from "@/adapters/sdk/contracts"

export function useSDKMentions(
  client: { contacts: Pick<SDKClient["contacts"], "watch"> },
  card: ClientConversation,
) {
  const groupId =
    card.type === "group"
      ? card.id
      : card.topic?.parentConversationType === "group"
        ? card.topic.parentConversationId
        : undefined
  const [members, setMembers] = useState<ClientConversationMember[]>([])
  useEffect(() => {
    if (!groupId) return
    let live = true
    const stop = client.contacts.watch(
      { kind: "members", groupId },
      (rows) => {
        if (!live) return
        const next: ClientConversationMember[] = []
        for (const row of rows) {
          if (row.pending || !row.role) continue
          next.push({
            id: row.id,
            type: row.type,
            name: row.name,
            nickname: row.type === "user" ? (row.nickname ?? "") : "",
            avatar: row.avatar ?? "",
            email: "",
            phone: "",
            role: row.role,
          })
        }
        setMembers(next)
      },
      () => {
        if (live) setMembers([])
      },
    )
    return () => {
      live = false
      stop()
    }
  }, [client, groupId])
  const candidates = useMemo(
    () =>
      groupId ? (members.length ? createMentionCandidates(members) : []) : createMentionCandidates([], false),
    [members, groupId],
  )
  const conversation = useMemo(() => (groupId ? { ...card, members } : card), [card, members, groupId])
  return { conversation, candidates, groupId }
}
