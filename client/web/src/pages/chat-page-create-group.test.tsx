import { useState } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { TopicDrawer } from "@/components/conversation/topic-drawer"
import { useConversationDrafts } from "@/hooks/use-conversation-drafts"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes, useLocation } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ChatPage } from "@/pages/chat-page"
import type {
  ClientConversation,
  ClientMessage,
  ClientUser,
} from "@/lib/client-data-api"
import {
  ClientDataContext,
  type ClientDataContextValue,
} from "@/lib/client-data-context"

vi.mock("@/features/projects/project-context", () => ({
  useProjects: () => ({ projects: [], refreshProjects: vi.fn() }),
}))
import {
  readLastConversationId,
  writeLastConversationId,
} from "@/lib/last-conversation"
import {
  RealtimeContext,
  type RealtimeContextValue,
} from "@/lib/realtime-context"
import { createConversationMessageState } from "@/lib/client-data-state"

const mocks = vi.hoisted(() => ({
  createConversationTopic: vi.fn(),
  forwardConversationMessages: vi.fn(),
  getConversationTopic: vi.fn(),
}))

vi.mock("@/features/topics/use-topics", () => ({ useTopics: () => mocks }))

describe("ChatPage create group dialog", () => {
  it("creates groups with and without selected apps", async () => {
    for (const appIds of [[], ["app-1"]]) {
      const user = userEvent.setup()
      const createGroupConversation = vi
        .fn()
        .mockResolvedValue(createGroupConversationResponse())
      const view = renderChatPage({ createGroupConversation })

      await openCreateGroupDialog(user)
      expect(screen.getByLabelText("群聊名称")).toHaveValue("新建群聊")

      if (appIds.length > 0) {
        await user.click(screen.getByRole("tab", { name: "应用" }))
        await user.click(screen.getByRole("checkbox", { name: "茉莉" }))
      }

      await user.click(screen.getByRole("button", { name: "创建" }))
      expect(createGroupConversation).toHaveBeenCalledWith(
        "新建群聊",
        [],
        appIds
      )

      view.unmount()
    }
  })
})

describe("ChatPage create topic confirmation", () => {
  it("creates the topic only after confirmation", async () => {
    const user = userEvent.setup()
    const conversation = createConversation("conversation-1", "产品群")
    const sourceMessage = createSourceMessage(conversation.id)
    mocks.createConversationTopic.mockReset()
    mocks.createConversationTopic.mockImplementation(
      () => new Promise(() => undefined)
    )
    renderChatPage(
      {
        ...createConversationOverrides([conversation]),
        getConversationMessageState: vi.fn(() => ({
          ...createConversationMessageState(),
          loaded: true,
          messages: [sourceMessage],
        })),
        updateMessageTopic: vi.fn(),
      },
      `/chat/${conversation.id}`
    )

    const sourceBody = await screen.findByText("讨论发布计划")
    const actionTrigger = sourceBody.closest("[data-message-action-trigger]")
    expect(actionTrigger).not.toBeNull()
    fireEvent.contextMenu(actionTrigger!)
    await user.click(await screen.findByRole("menuitem", { name: "创建话题" }))

    expect(mocks.createConversationTopic).not.toHaveBeenCalled()
    expect(
      screen.getByText(
        "将以这条消息作为起点创建一个独立话题，方便围绕它继续讨论。"
      )
    ).toBeVisible()

    await user.click(screen.getByRole("button", { name: "确认创建" }))

    await waitFor(() =>
      expect(mocks.createConversationTopic).toHaveBeenCalledWith(
        conversation.id,
        sourceMessage.id
      )
    )
  })
})

it("话题发送受理后保留等待期间新选的回复", async () => {
  const user = userEvent.setup()
  const topic = createConversation("topic", "话题")
  const first = createSourceMessage(topic.id)
  const second: ClientMessage = {
    ...first,
    id: "second",
    seq: 2,
    clientMessageId: "c2",
    body: { type: "text", content: "新的引用" },
  }
  mocks.getConversationTopic.mockResolvedValue({
    conversation: topic,
    parentConversation: { id: "parent" },
    sourceMessage: first,
  })
  let accept!: (message: ClientMessage) => void
  const sendConversationText = vi.fn(
    () =>
      new Promise<ClientMessage>((resolve) => {
        accept = resolve
      })
  )
  function Topic(){
    const draftState=useConversationDrafts()
    return <TopicDrawer draftState={draftState} conversationId={topic.id} open onOpenChange={vi.fn()} />
  }
  const data = createClientDataValue({
    sendConversationText,
    getConversationMessageState: () => ({
      ...createConversationMessageState(),
      loaded: true,
      messages: [first, second],
    }),
  })
  render(
    <MemoryRouter>
      <RealtimeContext.Provider value={createRealtimeValue()}>
        <ClientDataContext.Provider value={data}>
          <Topic />
        </ClientDataContext.Provider>
      </RealtimeContext.Provider>
    </MemoryRouter>
  )
  async function reply(text: string) {
    fireEvent.contextMenu(await screen.findByText(text))
    await user.click(await screen.findByRole("menuitem", { name: "回复" }))
  }
  await reply("讨论发布计划")
  const editor = screen.getByPlaceholderText("输入消息")
  fireEvent.change(editor, { target: { value: "收到" } })
  fireEvent.keyDown(editor, { key: "Enter" })
  expect(sendConversationText).toHaveBeenCalledWith(topic.id, "收到", {
    replyToMessageId: first.id,
  })
  await reply("新的引用")
  await act(async () => accept(first))
  expect(screen.getAllByText("新的引用")).toHaveLength(2)
})

it.each(["sending", "failed"] as const)(
  "本地消息 %s 可复制但不可引用、转发或多选",
  async (deliveryStatus) => {
    const user = userEvent.setup()
    const conversation = createConversation("conversation-1", "产品群")
    const sent = createSourceMessage(conversation.id)
    const retry = vi.fn()
    const local: ClientMessage = {
      ...sent,
      id: "local:42",
      clientMessageId: "pending",
      seq: 0,
      sender: { type: "user", id: "user-1" },
      body: { type: "text", content: "未确认正文" },
      deliveryStatus,
      retry,
    }
    renderChatPage(
      {
        ...createConversationOverrides([conversation]),
        getConversationMessageState: () => ({
          ...createConversationMessageState(),
          loaded: true,
          messages: [sent, local],
        }),
      },
      "/chat/" + conversation.id
    )
    const body = await screen.findByText("未确认正文")
    if (deliveryStatus === "failed") {
      await user.click(screen.getByRole("button", { name: "重试发送消息" }))
      expect(retry).toHaveBeenCalledTimes(1)
    }
    fireEvent.contextMenu(body)
    expect(screen.getByRole("menuitem", { name: "复制" })).not.toHaveAttribute(
      "data-disabled"
    )
    for (const name of ["回复", "转发", "多选"]) {
      expect(screen.getByRole("menuitem", { name })).toHaveAttribute(
        "data-disabled"
      )
    }
    expect(screen.queryByRole("menuitem", { name: /创建话题|撤回/ })).toBeNull()
    await user.keyboard("{Escape}")
    fireEvent.contextMenu(screen.getByText("讨论发布计划"))
    await user.click(screen.getByRole("menuitem", { name: "多选" }))
    const selectionBody = screen.getByText("未确认正文")
    await user.click(selectionBody)
    expect(screen.getByText("已选择 1 条")).toBeVisible()
    expect(
      selectionBody
        .closest("[data-message-selection-row]")
        ?.querySelector('[role="checkbox"]')
    ).toBeDisabled()
  }
)

describe("ChatPage topic source forwarding", () => {
  it("renders the virtual source normally but excludes it from forwarding", async () => {
    const user = userEvent.setup()
    const parent = createConversation("conversation-parent", "父会话")
    const topic: ClientConversation = {
      ...createConversation("conversation-topic", "讨论发布计划"),
      topic: {
        archived: false,
        parentConversationId: parent.id,
        parentConversationName: parent.name,
        parentConversationType: "group",
        participating: true,
        sourceMessageId: "message-source",
        sourceMessageSeq: 8,
        sourceSender: {
          avatar: "",
          id: "user-2",
          name: "Bob",
          type: "user",
        },
      },
      type: "topic",
    }
    const sourceMessage = {
      body: { content: "讨论发布计划", type: "text" as const },
      createdAt: "2026-07-20T10:00:00Z",
      id: "message-source",
      revokedAt: null,
      sender: {
        avatar: "",
        id: "user-2",
        name: "Bob",
        type: "user" as const,
      },
      seq: 8,
      summary: "讨论发布计划",
    }
    const virtualSource: ClientMessage = {
      ...createSourceMessage(topic.id),
      id: "virtual-topic-source",
      sender: { id: "user-2", type: "user" },
      seq: 0,
      virtualType: "topic_source",
    }
    const topicReply: ClientMessage = {
      ...createSourceMessage(topic.id),
      body: { content: "话题回复", type: "text" },
      id: "message-reply",
      seq: 1,
    }
    mocks.getConversationTopic.mockReset()
    mocks.getConversationTopic.mockResolvedValue({
      canArchive: false,
      canParticipate: false,
      conversation: topic,
      parentConversation: {
        id: parent.id,
        name: parent.name,
        type: parent.type,
      },
      sourceMessage,
    })
    mocks.forwardConversationMessages.mockReset()
    mocks.forwardConversationMessages.mockResolvedValue({
      failedCount: 0,
      results: [
        {
          conversationId: parent.id,
          messages: [],
          status: "sent",
        },
      ],
      sentCount: 1,
    })
    renderChatPage(
      {
        ...createConversationOverrides([topic, parent]),
        getConversationMessageState: vi.fn((conversationId: string) =>
          conversationId === topic.id
            ? {
                ...createConversationMessageState(),
                loaded: true,
                messages: [virtualSource, topicReply],
              }
            : createConversationMessageState()
        ),
      },
      `/chat/${topic.id}`
    )

    const sourceContent = (await screen.findAllByText("讨论发布计划")).at(-1)!
    expect(
      screen.queryByRole("button", { name: "话题列表" })
    ).not.toBeInTheDocument()
    fireEvent.contextMenu(sourceContent)
    expect(screen.getByRole("menuitem", { name: "多选" })).toHaveAttribute(
      "data-disabled"
    )
    fireEvent.keyDown(document, { key: "Escape" })

    fireEvent.contextMenu(screen.getByText("话题回复"))
    await user.click(screen.getByRole("menuitem", { name: "多选" }))
    expect(screen.getByText("已选择 1 条")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "合并转发" })).toBeDisabled()

    await user.click(screen.getByRole("button", { name: "逐条转发" }))
    await user.click(screen.getByRole("checkbox", { name: parent.name }))
    await user.click(screen.getByRole("button", { name: "转发（1）" }))

    await waitFor(() =>
      expect(mocks.forwardConversationMessages).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceConversationId: topic.id,
          messageIds: [topicReply.id],
          mode: "separate",
          targetConversationIds: [parent.id],
        })
      )
    )
  })
})

describe("ChatPage app direct access", () => {
  it("renders retained app history as read-only after access is revoked", async () => {
    const conversation: ClientConversation = {
      ...createConversation("conversation-app-1", "受限应用"),
      canSend: false,
      type: "app",
    }
    const sourceMessage = createSourceMessage(conversation.id)
    renderChatPage(
      {
        ...createConversationOverrides([conversation]),
        getConversationMessageState: vi.fn(() => ({
          ...createConversationMessageState(),
          loaded: true,
          messages: [sourceMessage],
        })),
      },
      `/chat/${conversation.id}`
    )

    expect(await screen.findByText("你当前无权直接使用此应用")).toBeVisible()
    expect(screen.getByRole("button", { name: "话题列表" })).toBeVisible()
    expect(
      screen.queryByTestId("conversation-panel-composer")
    ).not.toBeInTheDocument()
  })
})

describe("ChatPage last conversation", () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it("records the active conversation for the current user", async () => {
    const conversation = createConversation("conversation-1", "产品群")
    renderChatPage(
      createConversationOverrides([conversation]),
      "/chat/conversation-1"
    )

    await waitFor(() =>
      expect(readLastConversationId("user-1")).toBe("conversation-1")
    )
  })

  it("restores the last valid conversation when entering /chat", async () => {
    const conversation = createConversation("conversation-1", "产品群")
    const overrides = createConversationOverrides([conversation])
    writeLastConversationId("user-1", conversation.id)

    renderChatPage(overrides)

    await waitFor(() =>
      expect(screen.getByTestId("chat-location")).toHaveTextContent(
        "/chat/conversation-1"
      )
    )
    expect(overrides.ensureConversationMessages).toHaveBeenCalledWith(
      "conversation-1"
    )
  })

  it("reloads messages when the active conversation state disappears", async () => {
    const user = userEvent.setup()
    const conversation = createConversation("conversation-1", "产品群")
    const message = createSourceMessage(conversation.id)
    const ensureConversationMessages = vi.fn()

    function MessageStateHarness() {
      const [messageState, setMessageState] = useState({
        ...createConversationMessageState(),
        loaded: true,
        messages: [message],
      })
      return (
        <ClientDataContext.Provider
          value={createClientDataValue({
            ...createConversationOverrides([conversation]),
            ensureConversationMessages,
            getConversationMessageState: () => messageState,
          })}
        >
          <button
            onClick={() => setMessageState(createConversationMessageState())}
            type="button"
          >
            clear message state
          </button>
          <ChatPage />
        </ClientDataContext.Provider>
      )
    }

    render(
      <MemoryRouter initialEntries={[`/chat/${conversation.id}`]}>
        <RealtimeContext.Provider value={createRealtimeValue()}>
          <Routes>
            <Route
              path="/chat/:conversationId?"
              element={<MessageStateHarness />}
            />
          </Routes>
        </RealtimeContext.Provider>
      </MemoryRouter>
    )

    expect(await screen.findByText("讨论发布计划")).toBeVisible()
    expect(ensureConversationMessages).not.toHaveBeenCalled()

    await user.click(
      screen.getByRole("button", { name: "clear message state" })
    )

    await waitFor(() =>
      expect(ensureConversationMessages).toHaveBeenCalledWith(conversation.id)
    )
  })

  it("clears a stored conversation that is no longer available", async () => {
    writeLastConversationId("user-1", "missing-conversation")

    renderChatPage()

    await waitFor(() => expect(readLastConversationId("user-1")).toBe(""))
    expect(screen.getByTestId("chat-location")).toHaveTextContent("/chat")
  })

  it("keeps an explicit conversation route and records it as the latest", async () => {
    const previousConversation = createConversation(
      "conversation-1",
      "之前的群聊"
    )
    const explicitConversation = createConversation(
      "conversation-2",
      "显式打开的群聊"
    )
    writeLastConversationId("user-1", previousConversation.id)

    renderChatPage(
      createConversationOverrides([previousConversation, explicitConversation]),
      "/chat/conversation-2"
    )

    expect(screen.getByTestId("chat-location")).toHaveTextContent(
      "/chat/conversation-2"
    )
    await waitFor(() =>
      expect(readLastConversationId("user-1")).toBe("conversation-2")
    )
  })
})

async function openCreateGroupDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "发起群聊" }))
}

function renderChatPage(
  overrides: Partial<ClientDataContextValue> = {},
  initialEntry = "/chat"
) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <RealtimeContext.Provider value={createRealtimeValue()}>
        <ClientDataContext.Provider value={createClientDataValue(overrides)}>
          <Routes>
            <Route
              path="/chat/:conversationId?"
              element={
                <>
                  <ChatPage />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </ClientDataContext.Provider>
      </RealtimeContext.Provider>
    </MemoryRouter>
  )
}

function createRealtimeValue(): RealtimeContextValue {
  return {
    ready: true,
    status: "connected",
    sendRealtimeRequest: vi.fn().mockResolvedValue(undefined),
    subscribeRealtimeEvent: vi.fn(() => () => undefined),
  }
}

function LocationProbe() {
  return <output data-testid="chat-location">{useLocation().pathname}</output>
}

function createConversationOverrides(
  conversations: ClientConversation[]
): Partial<ClientDataContextValue> {
  return {
    conversations,
    ensureConversationMessages: vi.fn(),
    focusConversationMessage: vi.fn(),
    getConversation: vi.fn(
      (conversationId: string) =>
        conversations.find(
          (conversation) => conversation.id === conversationId
        ) ?? null
    ),
  }
}

function createClientDataValue(
  overrides: Partial<ClientDataContextValue>
): ClientDataContextValue {
  const me: ClientUser = {
    avatar: "",
    createdAt: "2026-07-10T00:00:00Z",
    email: "alice@example.com",
    id: "user-1",
    lastOnlineAt: null,
    name: "Alice",
    nickname: "",
    phone: "",
    status: "active",
  }

  return {
    contactApps: [
      {
        avatar: "/assets/apps/assistant.webp",
        creatorUserId: null,
        description: "AI 助手",
        id: "app-1",
        name: "茉莉",
        online: true,
        type: "app",
      },
    ],
    contactGroups: [],
    contacts: [
      {
        avatar: "",
        email: "bob@example.com",
        id: "user-2",
        lastOnlineAt: null,
        name: "Bob",
        nickname: "",
        online: false,
        phone: "",
        type: "user",
      },
    ],
    contactsError: null,
    contactsLoading: false,
    contactsRefreshing: false,
    usersById: {},
    ensureUsers: vi.fn().mockResolvedValue(undefined),
    getUser: vi.fn(),
    invalidateUsers: vi.fn(),
    updateUserPresence: vi.fn(),
    conversations: [],
    me,
    meError: null,
    meLoading: false,
    meRefreshing: false,
    applyEntitySnapshot: vi.fn(),
    addGroupConversationMembers: vi.fn(),
    createGroupConversation: vi.fn(),
    compactConversationMessages: vi.fn(),
    consumeConversationMessageFocus: vi.fn(),
    registerConversationMessageView: vi.fn(() => vi.fn()),
    dismissConversation: vi.fn(),
    dissolveGroupConversation: vi.fn(),
    ensureConversationMessages: vi.fn(),
    focusConversationMessage: vi.fn(),
    getConversation: vi.fn(() => null),
    getConversationMessageState: vi.fn(),
    joinGroupConversation: vi.fn(),
    leaveGroupConversation: vi.fn(),
    loadAfterConversationMessages: vi.fn(),
    loadBeforeConversationMessages: vi.fn(),
    markConversationRead: vi.fn(),
    setConversationPinned: vi.fn(),
    setConversationMuted: vi.fn(),
    forwardConversationMessages: mocks.forwardConversationMessages,
    openAppConversation: vi.fn(),
    openDirectConversation: vi.fn(),
    refreshContacts: vi.fn(),
    refreshConversations: vi.fn(),
    refreshRestoredConversation: vi.fn(),
    restoreConversation: vi.fn(),
    refreshMe: vi.fn(),
    removeConversation: vi.fn(),
    removeGroupConversationMember: vi.fn(),
    returnToLatestConversationMessages: vi.fn(),
    respondToChoice: vi.fn(),
    revokeConversationMessage: vi.fn(),
    setMessageReaction: vi.fn(),
    sendConversationFile: vi.fn(),
    sendConversationImage: vi.fn(),
    sendConversationVideo: vi.fn(),
    sendConversationVoice: vi.fn(),
    sendConversationSticker: vi.fn(),
    sendConversationLink: vi.fn(),
    sendConversationMarkdown: vi.fn(),
    sendConversationCard: vi.fn(),
    sendConversationText: vi.fn(),
    setGroupConversationPrivate: vi.fn(),
    setGroupConversationPublic: vi.fn(),
    updateConversationLastChoiceSeq: vi.fn(),
    updateConversationLastReadSeq: vi.fn(),
    updateConversationLastMentionedSeq: vi.fn(),
    updateConversationPinned: vi.fn(),
    updateConversationMuted: vi.fn(),
    updateGroupConversationAnnouncement: vi.fn(),
    updateGroupConversationAvatar: vi.fn(),
    updateGroupConversationName: vi.fn(),
    ...overrides,
  }
}

function createGroupConversationResponse(): ClientConversation {
  return createConversation("conversation-group-1", "新建群聊")
}

function createConversation(id: string, name: string): ClientConversation {
  return {
    avatar: "",
    createdAt: "2026-07-10T00:00:00Z",
    id,
    lastMessageAt: null,
    lastMessageId: null,
    lastMessageSeq: 0,
    lastMessageSender: null,
    lastMessageSummary: "",
    lastChoiceSeq: 0,
    lastMentionedSeq: 0,
    lastReadSeq: 0,
    memberCount: 1,
    members: [],
    name,
    type: "group",
    unreadCount: 0,
    visibility: "private",
  }
}

function createSourceMessage(conversationId: string): ClientMessage {
  return {
    body: { content: "讨论发布计划", type: "text" },
    clientMessageId: "client-message-1",
    conversationId,
    createdAt: "2026-07-20T10:00:00Z",
    id: "message-1",
    reactionVersion: 0,
    reactions: [],
    sender: { id: "user-1", type: "user" },
    seq: 1,
  }
}
