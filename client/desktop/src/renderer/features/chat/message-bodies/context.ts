import { createContext } from "react"
import type { ChatTarget } from "../../../../shared/sdk-compose"
import type { MentionLabelResolver } from "@/lib/message-mentions"

export const MediaContext = createContext({ targetId: "", conversationName: "" })
export const SdkBubbleTarget = createContext<ChatTarget | null>(null)
export const OpenProject = createContext<((projectId: string) => void) | null>(null)

export const MentionContext = createContext<{
  currentUserId: string
  resolveLabel: MentionLabelResolver
}>({ currentUserId: "", resolveLabel: () => undefined })
