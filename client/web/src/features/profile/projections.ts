import type {
  ClientConversation,
  ClientMessage,
  ContactApp,
  ContactGroup,
  ContactUser,
} from "@/lib/client-data-api"
export function hydrateContactGroupUsers(
  groups: ContactGroup[],
  apps: ContactApp[],
  usersById: Readonly<Record<string, ContactUser>>
) {
  const appsById = Object.fromEntries(apps.map((app) => [app.id, app]))
  return groups.map((group) => ({
    ...group,
    avatarMembers: group.avatarMembers.map((member) => {
      const profile = conversationIdentityProfile(
        member.type,
        member.id,
        usersById,
        appsById
      )
      return profile
        ? {
            ...member,
            avatar: profile.avatar,
            name: profile.name,
            nickname: profile.nickname,
          }
        : member
    }),
  }))
}

export function messageUserIDs(message: ClientMessage) {
  const ids = new Set<string>()
  if (message.sender.type === "user") ids.add(message.sender.id)
  if (message.replyTo?.sender.type === "user")
    ids.add(message.replyTo.sender.id)
  for (const reaction of message.reactions) {
    for (const user of reaction.users) {
      if (user.type !== "app") ids.add(user.id)
    }
  }
  for (const reply of message.topic?.recentReplies ?? []) {
    if (reply.sender.type === "user") ids.add(reply.sender.id)
  }
  return Array.from(ids)
}

export function hydrateMessageUsers(
  message: ClientMessage,
  usersById: Readonly<Record<string, ContactUser>>
) {
  let changed = false
  const reactions = message.reactions.map((reaction) => {
    let usersChanged = false
    const users = reaction.users.map((user) => {
      if (user.type === "app") return user
      const profile = usersById[user.id]
      const name = profile?.nickname || profile?.name
      if (!name || name === user.name) return user
      usersChanged = true
      return { ...user, name }
    })
    changed ||= usersChanged
    return usersChanged ? { ...reaction, users } : reaction
  })
  let replyTo = message.replyTo
  if (replyTo?.sender.type === "user") {
    const profile = usersById[replyTo.sender.id]
    const name = profile?.nickname || profile?.name
    if (name && name !== replyTo.sender.name) {
      changed = true
      replyTo = {
        ...replyTo,
        sender: { ...replyTo.sender, name },
      }
    }
  }
  return changed ? { ...message, reactions, replyTo } : message
}

export function conversationUserIDs(conversation: ClientConversation) {
  const ids = new Set<string>()
  for (const member of conversation.members ?? []) {
    if (member.type === "user" && member.id) ids.add(member.id)
  }
  if (conversation.lastMessageSender?.type === "user") {
    ids.add(conversation.lastMessageSender.id)
  }
  if (conversation.topic?.sourceSender.type === "user") {
    ids.add(conversation.topic.sourceSender.id)
  }
  return Array.from(ids)
}

export function hydrateConversationUsers(
  conversation: ClientConversation,
  usersById: Readonly<Record<string, ContactUser>>,
  appsById: Readonly<Record<string, ContactApp>>
) {
  let changed = false
  const members = conversation.members?.map((member) => {
    const profile = conversationIdentityProfile(
      member.type,
      member.id,
      usersById,
      appsById
    )
    if (!profile) return member
    const next = {
      ...member,
      avatar: profile.avatar,
      email: profile.email,
      name: profile.name,
      nickname: profile.nickname,
      phone: profile.phone,
    }
    if (
      next.avatar === member.avatar &&
      next.email === member.email &&
      next.name === member.name &&
      next.nickname === member.nickname &&
      next.phone === member.phone
    ) {
      return member
    }
    changed = true
    return next
  })
  let lastMessageSender = conversation.lastMessageSender
  if (lastMessageSender) {
    const profile = conversationIdentityProfile(
      lastMessageSender.type,
      lastMessageSender.id,
      usersById,
      appsById
    )
    const nickname = profile?.nickname ?? ""
    if (
      profile &&
      (lastMessageSender.name !== profile.name ||
        lastMessageSender.nickname !== nickname)
    ) {
      changed = true
      lastMessageSender = {
        ...lastMessageSender,
        name: profile.name,
        nickname,
      }
    }
  }
  let topic = conversation.topic
  if (topic) {
    const sender = topic.sourceSender
    const profile =
      sender.type === "user" ? usersById[sender.id] : appsById[sender.id]
    if (
      profile &&
      (sender.avatar !== profile.avatar || sender.name !== profile.name)
    ) {
      changed = true
      topic = {
        ...topic,
        sourceSender: {
          ...sender,
          avatar: profile.avatar,
          name: profile.name,
        },
      }
    }
  }
  return changed
    ? { ...conversation, lastMessageSender, members, topic }
    : conversation
}

function conversationIdentityProfile(
  type: "app" | "system" | "user",
  id: string,
  usersById: Readonly<Record<string, ContactUser>>,
  appsById: Readonly<Record<string, ContactApp>>
) {
  if (type === "user") {
    const user = usersById[id]
    return user
      ? {
          avatar: user.avatar,
          email: user.email,
          name: user.name,
          nickname: user.nickname,
          phone: user.phone,
        }
      : undefined
  }
  if (type === "app") {
    const app = appsById[id]
    return app
      ? {
          avatar: app.avatar,
          email: "",
          name: app.name,
          nickname: "",
          phone: "",
        }
      : undefined
  }
  return undefined
}
