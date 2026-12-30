// 相同的会话快照分别经过 Web、桌面和移动端的正式列表适配器。
const sender = { id: "other", type: "user" as const, name: "张三", nickname: "小张", avatar: null }
const last = {
  id: "msg",
  seq: 8,
  type: "text",
  senderId: sender.id,
  senderName: "旧名",
  senderProfile: sender,
  createdAt: 1,
  summary: "收到",
  revoked: false,
}
const group = {
  type: "group" as const,
  lastMessage: last,
  lastMessageSeq: 8,
  lastReadSeq: 5,
  unreadCount: 3,
}
const choice = {
  ...group,
  lastMessage: { ...last, type: "choice", summary: "[选择] 明天几点？" },
  lastChoiceSeq: 7,
  lastMentionedSeq: 7,
}

type Case = {
  row: {
    type: "group" | "app" | "direct" | "topic"
    lastMessage?: Omit<typeof last, "senderProfile"> & {
      senderProfile?: Omit<typeof sender, "type"> & { type: "user" | "app" }
    }
    lastMessageSeq?: number
    lastReadSeq?: number
    lastMentionedSeq?: number
    mentioned?: boolean
    lastChoiceSeq?: number
    unreadCount?: number
  }
  selected?: boolean
  draft?: string
  label?: string
  text: string
}
export const previewCases: Case[] = [
  { row: { type: "group" }, text: "暂无消息" },
  { row: group, text: "小张：收到" },
  { row: { ...group, type: "topic" }, text: "小张：收到" },
  { row: { ...group, type: "direct" }, text: "收到" },
  { row: { ...group, type: "app" }, text: "收到" },
  { row: { ...group, lastMessage: { ...last, senderId: "ME" } }, text: "收到" },
  { row: { ...group, type: "topic", lastMessage: { ...last, senderId: "me" } }, text: "收到" },
  {
    row: { ...group, lastMessage: { ...last, senderProfile: { ...sender, nickname: " " } } },
    text: "张三：收到",
  },
  { row: { ...group, lastMessage: { ...last, senderProfile: undefined } }, text: "旧名：收到" },
  {
    row: {
      ...group,
      lastMessage: { ...last, senderProfile: { ...sender, id: "wrong" }, senderName: "未知用户" },
    },
    text: "收到",
  },
  {
    row: {
      ...group,
      lastMessage: {
        ...last,
        senderProfile: undefined,
        senderName: "550e8400-e29b-41d4-a716-446655440000",
      },
    },
    text: "收到",
  },
  {
    row: {
      ...group,
      lastMessage: {
        ...last,
        senderProfile: { ...sender, type: "app", name: "助手" },
        summary: "[文件] 项目.pdf",
      },
    },
    text: "助手：[文件] 项目.pdf",
  },
  {
    row: { ...group, lastMessage: { ...last, type: "system_event", summary: "小张加入群聊" } },
    text: "小张加入群聊",
  },
  { row: { ...group, lastMessage: { ...last, revoked: true } }, text: "该消息已被撤回" },
  { row: choice, label: "[选择]", text: "小张：明天几点？" },
  {
    row: { ...group, lastMentionedSeq: 8, lastChoiceSeq: 6 },
    label: "[有人 @ 我]",
    text: "小张：收到",
  },
  { row: { ...group, lastMentionedSeq: 5, lastChoiceSeq: 5 }, text: "小张：收到" },
  { row: { ...group, mentioned: true }, label: "[有人 @ 我]", text: "小张：收到" },
  {
    row: { ...group, lastMessage: { ...last, type: "sticker", summary: "" } },
    text: "小张：[表情]",
  },
  {
    row: { ...group, lastMessage: { ...last, type: "link", summary: "[链接] 工作台" } },
    text: "小张：[链接] 工作台",
  },
  { row: choice, draft: "  草稿\n 正文 ", label: "[草稿]", text: "草稿 正文" },
  { row: choice, draft: "  ", label: "[选择]", text: "小张：明天几点？" },
  { row: choice, draft: "未发送", selected: true, text: "小张：[选择] 明天几点？" },
]
