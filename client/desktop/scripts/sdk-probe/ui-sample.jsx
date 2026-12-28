// 只在独立对照构建中使用。两种页面使用相同的合成数据，不提供任何真实账号或文件访问能力。
import React from "react"
import { createRoot } from "react-dom/client"
import { MotionConfig } from "motion/react"
import { AnimatedToastProvider } from "@/components/motion/animated-toast-provider"
import { NotificationPermissionProvider } from "@/notification-permission-provider"
import { UpdateProvider } from "@/update-provider"
import { WindowTitleBar } from "@/components/window-title-bar"
import { DEFAULT_SHORTCUTS } from "../shared/desktop"
import "@/styles.css"
import { Page } from "./sample-entry"
const sdk = !!__SAMPLE_SDK__
const theme = location.hash === "#dark" ? "dark" : "light"
document.documentElement.classList.toggle("dark", theme === "dark")
const id = (n) => "10000000-0000-4000-9000-" + String(n).padStart(12, "0")
const targetId = "visual-only",
  me = id(1),
  peer = id(2),
  groupId = id(3)
const user = { name: "陈雨", nickname: "", id: me, email: "", phone: "" }
const server = { id: "loopback", name: "演示组织", url: "http://127.0.0.1" }
const connection = { user, server, targetId, info: { organizationName: server.name } }
const noop = () => {},
  subscribe = () => noop,
  ok = async (data) => ({ ok: true, data }),
  done = () => ok(null)
const contacts = {
  users: [user, { ...user, id: peer, name: "林一" }].map((u) => ({
    ...u,
    avatarId: u.id,
    avatarType: "user",
    online: true,
  })),
  apps: [],
  groups: [
    {
      id: groupId,
      name: "设计协作组",
      avatarId: groupId,
      avatarType: "group",
      memberCount: 2,
      joined: true,
      visibility: "private",
    },
  ],
}
const projects = {
  projects: [
    { id: id(5), name: "客户端体验", description: "界面细节与交互验收" },
    { id: id(6), name: "发布准备", description: "版本计划" },
  ],
  personalProject: null,
}
const time = new Date(2026, 0, 6, 10, 10).getTime()
const sample = new URLSearchParams(location.search).get("sample")
const photo =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 124"><rect width="220" height="124" fill="#cae6f2"/><circle cx="176" cy="32" r="17" fill="#fff6c2"/><path fill="#49988c" d="M0 98L76 30L157 124H0Z"/><path fill="#346e67" d="M28 124L136 48L220 108V124Z"/></svg>',
  )
const media = {
  image: { name: "图片", width: 220, height: 124, caption: "山间日出" },
  video: { name: "日出.webm", sizeBytes: 1024, contentType: "video/webm" },
  file: { name: "项目资料.pdf", sizeBytes: 142080 },
  voice: { name: "语音", durationMs: 9400, transcript: "我们下午三点见。" },
}
const rooms = [
  {
    id: groupId,
    title: "设计协作组",
    kind: "group",
    memberCount: 2,
    summary: "收到，我来整理。",
    entity: { type: "group", id: groupId },
  },
  {
    id: id(4),
    title: "林一",
    kind: "direct",
    entity: { type: "user", id: peer },
    summary: "明天见",
  },
].map((r, i) => ({
  ...r,
  time: time - i * 60000,
  lastRead: 3,
  lastSeq: 3,
  unread: 0,
  pinned: false,
  muted: false,
  canSend: true,
  canRead: true,
}))
const rows = [
  "下午一起看一下这版交互？",
  "好的，先看 **会话列表** 和输入区。",
  "收到，我来整理。",
].map((text, i) => ({
  text,
  id: id(10 + i),
  seq: i + 1,
  time: new Date(time + i * 60000).toISOString(),
  kind: i === 1 ? "markdown" : "text",
  senderType: "user",
  senderId: i === 1 ? me : peer,
  mine: i === 1,
  author: i === 1 ? "我" : "林一",
  details: {
    canForward: true,
    canReact: true,
    canStartTopic: true,
    canRevoke: i === 1,
    reactions: [],
  },
}))
const bundle = [
  { author: "林一", time: rows[0].time, kind: "text", text: "周三开会" },
  { author: "陈雨", time: rows[1].time, kind: "markdown", text: "**好的**" },
]
if (sample === "cards" || sample === "pictures") {
  const kinds = sample === "cards" ? ["file", "voice", "forward_bundle"] : ["image", "video"]
  kinds.forEach((kind, i) => {
    const fields = media[kind]
    rows[i] = {
      ...rows[i],
      kind: "summary",
      text: "[合成记录]",
      ...(fields ? { media: { key: id(80 + i), kind, ...fields } } : { bundle }),
    }
  })
}
function originalBody(m) {
  if (m.media)
    return { ...m.media, type: m.media.kind, fileId: m.media.key, durationMS: m.media.durationMs }
  if (m.bundle)
    return {
      type: "forward_bundle",
      itemCount: m.bundle.length,
      items: m.bundle.map((item) => ({
        senderName: item.author,
        senderType: "user",
        sentAt: item.time,
        summary: item.text,
        body: originalBody(item),
      })),
    }
  return { type: m.kind, content: m.text }
}
let emit = noop
const reader = {
  onChanged: (fn) => {
    emit = fn
    return noop
  },
  start: async (scope) => {
    emit({ ...scope, type: "rooms", rooms })
    return ok(null)
  },
  stop: done,
  deselect: done,
  select: async (query) => {
    emit({
      ...query,
      type: "page",
      page: { messages: rows, before: false, after: false, gap: false },
    })
    emit({
      ...query,
      type: "draft",
      draft: {
        content: { text: "", mentions: [], replyTarget: null, markdown: false },
        editSeq: 0,
        snapshotId: "sample",
      },
    })
    return ok(null)
  },
}
const list = rooms.map((r) => ({
  id: r.id,
  type: r.kind,
  name: r.title,
  memberCount: r.memberCount,
  avatarType: r.entity.type,
  avatarId: r.entity.id,
  createdAt: new Date(r.time).toISOString(),
  lastMessageAt: new Date(r.time).toISOString(),
  lastMessageSummary: r.summary,
  lastMessageSeq: 3,
  lastReadSeq: 3,
  canSend: true,
  unreadCount: 0,
  isBuiltinAssistant: false,
  notificationMuted: false,
  pinned: false,
}))
const accountData = {
  getContacts: () => ok(contacts),
  refreshContacts: () => ok(contacts),
  getAvatar: ({ type }) => ok({ type, status: "fallback" }),
  onChanged: subscribe,
  listProjects: () => ok(projects),
  listConversations: () => ok(list),
  listMessages: () =>
    ok(
      rows.map((m) => ({
        ...m,
        conversationId: groupId,
        createdAt: m.time,
        senderName: m.mine ? "" : m.author,
        isMine: m.mine,
        bodyType: originalBody(m).type,
        content: m.text,
        body: originalBody(m),
        reactions: [],
        clientMessageId: "",
      })),
    ),
  refreshGroupProfile: done,
  onSyncStateChange: subscribe,
  onConversationPresenceChanged: subscribe,
  markConversationRead: done,
  resolveUserNames: () => ok([]),
  sendConversationStatus: done,
}
const sdkOffice = {
  directory: () => ok(contacts),
  onChanged: subscribe,
  onPresence: (fn) => {
    sdkOffice.notify = fn
    return noop
  },
  setPresence: (args) => {
    for (const item of args.items)
      sdkOffice.notify({ ...item, viewId: args.viewId, targetId, online: true })
    return ok(null)
  },
}
window.desktop = {
  accountData,
  taskWindows: { onChanged: subscribe },
  getAppSettings: () => ok({ shortcuts: DEFAULT_SHORTCUTS }),
  windowControls: {
    platform: "linux",
    getMaximized: async () => false,
    onMaximizedChange: subscribe,
  },
  onRequestSignOut: subscribe,
  onScreenCaptureChanged: subscribe,
  onOpenMessageNotification: subscribe,
  onUpdateProgress: subscribe,
  setActiveConversation: done,
  setUnreadAttention: done,
  checkForUpdates: () => ok({ updateAvailable: false }),
  ...(!sdk
    ? {
        media: {
          ensureCached: () => ok({ cacheKey: "sample", resourceUrl: photo, sizeBytes: 100 }),
          checkCached: () => ok(null),
          onDownloadProgress: subscribe,
        },
      }
    : {}),
  ...(sdk
    ? {
        reader,
        chatTools: {},
        sdkOffice,
        writer: {
          onForeground: subscribe,
          members: () => ok([{ id: peer, label: "林一", targetType: "user" }]),
          flush: done,
          edit: () => ok("sample"),
        },
        sdkMedia: {
          acquire: () =>
            ok({ token: "fixture", url: photo, contentType: "image/svg+xml", sizeBytes: 100 }),
          release: done,
          onProgress: subscribe,
          onCapture: subscribe,
          onRecordShortcut: subscribe,
          onInterrupt: subscribe,
          capabilities: () => ok({ screenshot: true, recording: false }),
        },
      }
    : {}),
}
const rail = {
  catalog: { servers: [server], activeServerId: server.id },
  theme,
  resolvedTheme: theme,
  onThemeChange: noop,
  onCatalogChange: noop,
  onUserUpdated: noop,
  onSignOut: async () => true,
  onRequestQuit: noop,
}
const props = sdk
  ? { bridge: reader, connection, rail }
  : {
      ...rail,
      targetId,
      serverUrl: server.url,
      organizationName: server.name,
      userId: me,
      userName: user.name,
      userEmail: "",
      isPreview: false,
      notificationTarget: null,
      onRefresh: noop,
      onNotificationHandled: noop,
    }
createRoot(document.getElementById("root")).render(
  <MotionConfig reducedMotion="always">
    <NotificationPermissionProvider>
      <AnimatedToastProvider>
        <UpdateProvider>
          <div className="flex h-dvh flex-col overflow-hidden">
            <WindowTitleBar brandTitle="即应 Chat" organizationName={server.name} />
            <div className="min-h-0 flex-1">
              <Page {...props} />
            </div>
          </div>
        </UpdateProvider>
      </AnimatedToastProvider>
    </NotificationPermissionProvider>
  </MotionConfig>,
)
