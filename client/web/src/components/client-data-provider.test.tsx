import * as React from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ClientDataProvider } from "@/components/client-data-provider"
import { useClientData } from "@/lib/client-data-context"

describe("ClientDataProvider", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each(["/api/client/contacts", "/api/client/users/resolve", "/api/client/projects?limit=100"])("首屏不等待后台请求 %s，也没有固定一秒等待", async (blockedUrl) => {
    vi.useFakeTimers()
    let finish!: () => void
    const blocked = new Promise<void>((resolve) => { finish = resolve })
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === blockedUrl) await blocked
      if (url === "/api/client/me") return jsonResponse(createCurrentUserResponse())
      if (url === "/api/client/conversations") return jsonResponse(createConversationsResponse([]))
      if (url === "/api/client/projects?limit=100") return jsonResponse(createProjectsResponse())
      if (url === "/api/client/contacts") return jsonResponse(createDiscoveryContactsResponse(true))
      if (url === "/api/client/users/resolve") return jsonResponse(createDiscoveryUsersResponse(init))
      throw new Error(`unexpected request: ${url}`)
    }))
    function Probe() {
      const { me, contactsLoading, projectsLoading } = useClientData()
      return <div data-testid="startup">{me?.id}:{String(contactsLoading)}:{String(projectsLoading)}</div>
    }
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><Probe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(0))
    await vi.waitFor(() => expect(screen.getByTestId("startup")).toHaveTextContent("user-1"), { timeout: 500 })
    expect(screen.getByTestId("startup").textContent).toContain("true")
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByTestId("startup")).toHaveTextContent("user-1:false:false")
  })

  it("通讯录和项目后台失败不会把主界面退回初始化错误页", async () => {
    vi.useFakeTimers()
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") return jsonResponse(createCurrentUserResponse())
      if (url === "/api/client/conversations") return jsonResponse(createConversationsResponse([]))
      throw new Error("secondary offline")
    }))
    function Probe() {
      const { contactsError, projectsError } = useClientData()
      return <div data-testid="startup">ready:{String(Boolean(contactsError))}:{String(Boolean(projectsError))}</div>
    }
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><Probe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(0))
    await vi.waitFor(() => expect(screen.getByTestId("startup")).toHaveTextContent("ready:true:true"), { timeout: 500 })
  })

  it("自动消息预取共享100条预算、最多三个请求并发，当前和未读会话优先", async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const blocked = new Promise<void>((resolve) => { finish = resolve })
    const requests: { id: string; limit: number }[] = []
    let active = 0
    let peak = 0
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") return jsonResponse(createCurrentUserResponse())
      if (url === "/api/client/contacts") return jsonResponse(createContactsResponse())
      if (url === "/api/client/projects?limit=100") return jsonResponse(createProjectsResponse())
      const message = url.match(/\/conversations\/([^/]+)\/messages\?/)
      if (message) {
        requests.push({ id: message[1], limit: Number(new URL(url, "https://example.test").searchParams.get("limit")) })
        peak = Math.max(peak, ++active)
        await blocked
        active -= 1
        return jsonResponse(createMessagesResponseFor(message[1]))
      }
      if (url.startsWith("/api/client/conversations")) return jsonResponse(createConversationsResponse(
        Array.from({ length: 40 }, (_, i) => ({ ...createConversationResponse(`c${i}`), last_message_seq: 20, unread_count: i === 35 ? 1 : 0 }))
      ))
      throw new Error(`unexpected request: ${url}`)
    }))
    function Probe() {
      const { syncLoadedConversationMessages } = useClientData()
      return <button onClick={() => syncLoadedConversationMessages()}>sync</button>
    }
    render(<MemoryRouter initialEntries={["/chat/c39"]}><ClientDataProvider><Probe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(0))
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "sync" })).toBeInTheDocument(), { timeout: 500 })
    fireEvent.click(screen.getByRole("button", { name: "sync" }))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(requests).toHaveLength(3)
    expect(requests.slice(0, 2).map(({ id }) => id)).toEqual(["c39", "c35"])
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0) })
    expect(requests).toHaveLength(5)
    expect(requests.reduce((sum, { limit }) => sum + limit, 0)).toBe(100)
    expect(peak).toBe(3)
  })

  it.each([false, true])("重连只刷新一轮普通资料并保留实体版本，实时新版本优先=%s", async (racing) => {
    vi.useFakeTimers()
    let lookups = 0
    let finish!: (value: Response) => void
    let nextResponse!: Response
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      if (url === "/api/client/conversations") return Promise.resolve(jsonResponse(createConversationsResponse([])))
      if (url === "/api/client/projects?limit=100") return Promise.resolve(jsonResponse(createProjectsResponse()))
      if (url === "/api/client/contacts") return Promise.resolve(jsonResponse(createDiscoveryContactsResponse(true)))
      if (url === "/api/client/users/resolve") {
        lookups++
        const response = createDiscoveryUsersResponse(init)
        for (const profile of response.data.users) profile.online = lookups > 1
        if (lookups === 2) {
          nextResponse = jsonResponse(response)
          return new Promise<Response>((resolve) => { finish = resolve })
        }
        return Promise.resolve(jsonResponse(response))
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    }))
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><DirectoryDiscoveryProbe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(lookups).toBe(1)
    fireEvent.click(screen.getByRole("button", { name: "apply user revision 3" }))
    await act(async () => vi.advanceTimersByTimeAsync(1))
    fireEvent.click(screen.getByRole("button", { name: "refresh fresh profiles" }))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(lookups).toBe(2)
    if (racing) fireEvent.click(screen.getByRole("button", { name: "apply user revision 4" }))
    await act(async () => { finish(nextResponse); await vi.advanceTimersByTimeAsync(0) })
    expect(lookups).toBe(2)
    expect(screen.getByTestId("directory-user-version")).toHaveTextContent(racing ? "4:false" : "3:true")
  })

  it("目录刷新被资料事件打断后重新读取，仍能发现新用户和应用", async () => {
    vi.useFakeTimers()
    let requests = 0
    let finish!: (value: Response) => void
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      if (url === "/api/client/conversations") return Promise.resolve(jsonResponse(createConversationsResponse([])))
      if (url === "/api/client/projects?limit=100") return Promise.resolve(jsonResponse(createProjectsResponse()))
      if (url === "/api/client/contacts") {
        if (++requests === 2) return new Promise<Response>((resolve) => { finish = resolve })
        return Promise.resolve(jsonResponse(createDiscoveryContactsResponse(requests > 2)))
      }
      if (url === "/api/client/users/resolve") return Promise.resolve(jsonResponse(createDiscoveryUsersResponse(init)))
      return Promise.reject(new Error(`unexpected request: ${url}`))
    }))
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><DirectoryDiscoveryProbe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    fireEvent.click(screen.getByRole("button", { name: "refresh directory" }))
    fireEvent.click(screen.getByRole("button", { name: "change directory metadata" }))
    await act(async () => { finish(jsonResponse(createDiscoveryContactsResponse(false))); await vi.advanceTimersByTimeAsync(0) })
    expect(requests).toBe(3)
    expect(screen.getByTestId("directory-users")).toHaveTextContent("user-2:New user")
    expect(screen.getByTestId("directory-apps")).toHaveTextContent("new-app")
  })

  it("较旧目录请求晚返回时不能移除已经发现的新条目", async () => {
    vi.useFakeTimers()
    let requests = 0
    let finish!: (value: Response) => void
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      if (url === "/api/client/conversations") return Promise.resolve(jsonResponse(createConversationsResponse([])))
      if (url === "/api/client/projects?limit=100") return Promise.resolve(jsonResponse(createProjectsResponse()))
      if (url === "/api/client/contacts") {
        if (++requests === 2) return new Promise<Response>((resolve) => { finish = resolve })
        return Promise.resolve(jsonResponse(createDiscoveryContactsResponse(requests > 2)))
      }
      if (url === "/api/client/users/resolve") return Promise.resolve(jsonResponse(createDiscoveryUsersResponse(init)))
      return Promise.reject(new Error(`unexpected request: ${url}`))
    }))
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><DirectoryDiscoveryProbe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    fireEvent.click(screen.getByRole("button", { name: "refresh directory" }))
    fireEvent.click(screen.getByRole("button", { name: "refresh directory" }))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByTestId("directory-apps")).toHaveTextContent("new-app")
    await act(async () => { finish(jsonResponse(createDiscoveryContactsResponse(false))); await vi.advanceTimersByTimeAsync(0) })
    expect(requests).toBe(3)
    expect(screen.getByTestId("directory-users")).toHaveTextContent("user-2:New user")
    expect(screen.getByTestId("directory-apps")).toHaveTextContent("new-app")
  })

  it.each(["cached", "pending"])("用户激活后立即绕过%s的负资料缓存", async (mode) => {
    vi.useFakeTimers()
    let active = false
    let lookups = 0
    let finish!: (value: Response) => void
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      if (url === "/api/client/conversations") return Promise.resolve(jsonResponse(createConversationsResponse([])))
      if (url === "/api/client/projects?limit=100") return Promise.resolve(jsonResponse(createProjectsResponse()))
      if (url === "/api/client/contacts") return Promise.resolve(jsonResponse(createDiscoveryContactsResponse(active)))
      if (url === "/api/client/users/resolve") {
        lookups++
        if (!active && mode === "pending") return new Promise<Response>((resolve) => { finish = resolve })
        return Promise.resolve(jsonResponse(active ? createDiscoveryUsersResponse(init) : { success: true, data: { users: [] } }))
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    }))
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><DirectoryDiscoveryProbe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    fireEvent.click(screen.getByRole("button", { name: "lookup inactive user" }))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(lookups).toBe(1)
    active = true
    fireEvent.click(screen.getByRole("button", { name: "refresh directory" }))
    await act(async () => {
      if (mode === "pending") finish(jsonResponse({ success: true, data: { users: [] } }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(lookups).toBe(2)
    expect(screen.getByTestId("directory-users")).toHaveTextContent("user-2:New user")
  })

  it("实体权限和头像快照立即更新，不覆盖期间的新消息与置顶", async () => {
    vi.useFakeTimers()
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      if (url === "/api/client/contacts") return Promise.resolve(jsonResponse(createContactsResponse()))
      if (url === "/api/client/conversations") return Promise.resolve(jsonResponse(createConversationsResponse([
        { ...createConversationResponse("group-1"), type: "group" },
      ])))
      if (url === "/api/client/projects?limit=100") return Promise.resolve(jsonResponse(createProjectsResponse()))
      return Promise.reject(new Error(`unexpected request: ${url}`))
    }))
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><EntitySnapshotProbe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    fireEvent.click(screen.getByRole("button", { name: "prepare local state" }))
    fireEvent.click(screen.getByRole("button", { name: "apply entity permissions" }))
    expect(screen.getByTestId("entity-state")).toHaveTextContent("admin:new.webp:8:true")
    fireEvent.click(screen.getByRole("button", { name: "apply old entity permissions" }))
    expect(screen.getByTestId("entity-state")).toHaveTextContent("admin:new.webp:8:true")
  })

  it("starts with conversation summaries without preloading 30 message pages", async () => {
    vi.useFakeTimers()
    const conversations = Array.from({ length: 31 }, (_, index) =>
      createConversationResponse(`conversation-${index + 1}`)
    )
    const requestedIds: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url === "/api/client/me")
          return Promise.resolve(jsonResponse(createCurrentUserResponse()))
        if (url === "/api/client/contacts")
          return Promise.resolve(jsonResponse(createContactsResponse()))
        if (url === "/api/client/conversations")
          return Promise.resolve(
            jsonResponse(createConversationsResponse(conversations))
          )
        if (url === "/api/client/projects?limit=100")
          return Promise.resolve(jsonResponse(createProjectsResponse()))
        if (url.includes("/messages")) requestedIds.push(url)
        return Promise.reject(new Error(`unexpected request: ${url}`))
      })
    )
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <ClientDataProvider>
          <BootstrapPreloadProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(screen.getByTestId("preloaded-count")).toHaveTextContent("0")
    expect(screen.getByTestId("failed-loaded")).toHaveTextContent("false")
    expect(requestedIds).toEqual([])
  })

  it("refreshes workspace data including the directory", async () => {
    vi.useFakeTimers()

    let meRequestCount = 0
    let contactsRequestCount = 0
    let conversationRequestCount = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)

      if (url === "/api/client/me") {
        meRequestCount += 1
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }

      if (url === "/api/client/contacts") {
        contactsRequestCount += 1
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }

      if (url === "/api/client/conversations") {
        conversationRequestCount += 1

        return Promise.resolve(
          jsonResponse(
            createConversationsResponse(
              conversationRequestCount === 1
                ? [createConversationResponse("conversation-1")]
                : [
                    createConversationResponse("conversation-1"),
                    createConversationResponse("conversation-2"),
                  ]
            )
          )
        )
      }

      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }

      return Promise.reject(new Error(`unexpected request: ${url}`))
    })

    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <ClientDataProvider>
          <ConversationCount />
        </ClientDataProvider>
      </MemoryRouter>
    )

    await act(async () => undefined)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(screen.getByTestId("conversation-count")).toHaveTextContent("1")
    expect(meRequestCount).toBe(1)
    expect(contactsRequestCount).toBe(1)
    expect(conversationRequestCount).toBe(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })

    expect(screen.getByTestId("conversation-count")).toHaveTextContent("2")
    expect(meRequestCount).toBe(2)
    expect(contactsRequestCount).toBe(2)
    expect(conversationRequestCount).toBe(2)
  })

  it("exposes restore refresh and restores a cached conversation omitted by the limited snapshot", async () => {
    vi.useFakeTimers()
    let conversationRequests = 0
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url === "/api/client/me")
          return Promise.resolve(jsonResponse(createCurrentUserResponse()))
        if (url === "/api/client/contacts")
          return Promise.resolve(jsonResponse(createContactsResponse()))
        if (url === "/api/client/projects?limit=100")
          return Promise.resolve(jsonResponse(createProjectsResponse()))
        if (url === "/api/client/conversations") {
          conversationRequests += 1
          return Promise.resolve(
            jsonResponse(
              createConversationsResponse(
                conversationRequests === 1
                  ? [createConversationResponse("old-conversation")]
                  : []
              )
            )
          )
        }
        if (url.includes("/messages?limit=20")) {
          return Promise.resolve(
            jsonResponse(createMessagesResponseFor("old-conversation"))
          )
        }
        return Promise.reject(new Error(`unexpected request: ${url}`))
      })
    )

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <ClientDataProvider>
          <RestoreProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(screen.getByTestId("restore-action-type")).toHaveTextContent(
      "function"
    )
    expect(screen.getByTestId("conversation-ids")).toHaveTextContent(
      "old-conversation"
    )
    fireEvent.click(screen.getByText("remove cached"))
    expect(screen.getByTestId("conversation-ids")).toBeEmptyDOMElement()
    await act(async () => fireEvent.click(screen.getByText("remote restored")))
    expect(screen.getByTestId("conversation-ids")).toHaveTextContent(
      "old-conversation"
    )
  })

  it("loads friend requests with a friends-only directory", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(jsonResponse(createConversationsResponse([])))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(
          jsonResponse({
            data: {
              apps: [],
              directory_mode: "friends",
              groups: [],
              user_ids: ["user-2"],
            },
            success: true,
          })
        )
      }
      if (url === "/api/client/friend-requests?direction=incoming") {
        return Promise.resolve(
          jsonResponse({
            data: {
              requests: [
                createFriendRequestResponse("request-1", "user-2", "user-1"),
              ],
            },
            success: true,
          })
        )
      }
      if (url === "/api/client/friend-requests?direction=outgoing") {
        return Promise.resolve(
          jsonResponse({ data: { requests: [] }, success: true })
        )
      }
      if (url === "/api/client/users/resolve") {
        const body = JSON.parse(String(init?.body)) as { user_ids: string[] }
        return Promise.resolve(
          jsonResponse({
            data: {
              users: body.user_ids.map((id) => ({
                avatar: "",
                email: `${id}@example.com`,
                id,
                name: "Bob",
                nickname: "",
                online: false,
                phone: "",
                type: "user",
                updated_at: "2026-08-11T00:00:00Z",
              })),
            },
            success: true,
          })
        )
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter initialEntries={["/contacts"]}>
        <ClientDataProvider>
          <FriendDirectoryProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(screen.getByTestId("directory-mode")).toHaveTextContent("friends")
    expect(screen.getByTestId("incoming-count")).toHaveTextContent("1")
    expect(screen.getByTestId("friend-name")).toHaveTextContent("Bob")
  })

  it("does not expose pending request users as contacts", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(jsonResponse(createConversationsResponse([])))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(
          jsonResponse({
            data: {
              apps: [],
              directory_mode: "friends",
              groups: [],
              user_ids: [],
            },
            success: true,
          })
        )
      }
      if (url === "/api/client/friend-requests?direction=incoming") {
        return Promise.resolve(
          jsonResponse({
            data: {
              requests: [
                createFriendRequestResponse("request-1", "user-2", "user-1"),
              ],
            },
            success: true,
          })
        )
      }
      if (url === "/api/client/friend-requests?direction=outgoing") {
        return Promise.resolve(
          jsonResponse({ data: { requests: [] }, success: true })
        )
      }
      if (url === "/api/client/users/resolve") {
        const body = JSON.parse(String(init?.body)) as { user_ids: string[] }
        return Promise.resolve(
          jsonResponse({
            data: {
              users: body.user_ids.map((id) => ({
                avatar: "",
                email: `${id}@example.com`,
                id,
                name: "Pending Bob",
                nickname: "",
                online: false,
                phone: "",
                type: "user",
                updated_at: "2026-08-11T00:00:00Z",
              })),
            },
            success: true,
          })
        )
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <ClientDataProvider>
          <FriendDirectoryProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(screen.getByTestId("directory-mode")).toHaveTextContent("friends")
    expect(screen.getByTestId("incoming-count")).toHaveTextContent("1")
    expect(screen.getByTestId("friend-name")).toBeEmptyDOMElement()
  })

  it.each([
    [500, [500]], [501, [500, 1]], [1322, [500, 500, 322]],
  ] as const)("%i人按500分批串行加载，并复用已获取资料", async (count, expected) => {
    vi.useFakeTimers()
    const ids = Array.from({ length: count }, (_, i) => `batch-user-${i}`)
    const requests: string[][] = []
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let active = 0
    let peak = 0
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") return jsonResponse(createCurrentUserResponse())
      if (url === "/api/client/contacts") return jsonResponse(createContactsResponse())
      if (url === "/api/client/projects?limit=100") return jsonResponse(createProjectsResponse())
      if (url === "/api/client/users/resolve") {
        const batch = (JSON.parse(String(init?.body)) as { user_ids: string[] }).user_ids
        requests.push(batch)
        peak = Math.max(peak, ++active)
        await blocked
        active -= 1
        return jsonResponse({ success: true, data: { users: batch.map((id) => ({
          id, name: id, email: `${id}@example.com`, avatar: "", type: "user", online: false,
          updated_at: "2026-07-09T01:00:00Z",
        })) } })
      }
      throw new Error(`unexpected request: ${url}`)
    }))
    function Probe() {
      const { ensureUsers, usersById } = useClientData()
      return <><button onClick={() => void ensureUsers([...ids, ids[0]!, " "])}>加载批次</button>
        <span data-testid="batch-last">{usersById[ids[count - 1]!]?.name}</span></>
    }
    render(<MemoryRouter initialEntries={["/tasks/project-1/task-1"]}><ClientDataProvider><Probe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    fireEvent.click(screen.getByRole("button", { name: "加载批次" }))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(requests).toHaveLength(1)
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0) })
    await vi.waitFor(() => expect(screen.getByTestId("batch-last")).toHaveTextContent(ids[count - 1]!))
    expect(requests.map((batch) => batch.length)).toEqual(expected)
    expect(peak).toBe(1)
    fireEvent.click(screen.getByRole("button", { name: "加载批次" }))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(requests).toHaveLength(expected.length)
  })

  it("batches and caches user profile resolution", async () => {
    vi.useFakeTimers()
    const resolveRequests: string[][] = []
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      if (url === "/api/client/users/resolve") {
        const body = JSON.parse(String(init?.body)) as { user_ids: string[] }
        resolveRequests.push(body.user_ids)
        return Promise.resolve(
          jsonResponse({
            data: {
              users: body.user_ids.map((id) => ({
                avatar: "",
                email: `${id}@example.com`,
                id,
                name: id === "user-2" ? "Bob" : "Carol",
                nickname: "",
                online: false,
                phone: "",
                type: "user",
                updated_at: "2026-07-09T01:00:00Z",
              })),
            },
            success: true,
          })
        )
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter initialEntries={["/tasks/project-1/task-1"]}>
        <ClientDataProvider>
          <UserDirectoryProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    act(() => screen.getByRole("button", { name: "resolve users" }).click())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByTestId("resolved-user")).toHaveTextContent("Bob")
    expect(resolveRequests).toEqual([["user-2", "user-3"]])

    act(() => screen.getByRole("button", { name: "resolve users" }).click())
    await act(async () => undefined)
    expect(resolveRequests).toHaveLength(1)
  })

  it("does not resolve users that were never cached when invalidated", async () => {
    vi.useFakeTimers()
    let resolveRequestCount = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      if (url === "/api/client/users/resolve") {
        resolveRequestCount += 1
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter initialEntries={["/tasks/project-1/task-1"]}>
        <ClientDataProvider>
          <UserDirectoryProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    act(() => screen.getByRole("button", { name: "invalidate user" }).click())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(resolveRequestCount).toBe(0)
  })

  it("rejects an in-flight profile response older than an invalidation event", async () => {
    vi.useFakeTimers()
    let releaseFirstResponse!: () => void
    let resolveRequestCount = 0
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      if (url === "/api/client/users/resolve") {
        resolveRequestCount += 1
        const body = JSON.parse(String(init?.body)) as { user_ids: string[] }
        const response = jsonResponse({
          data: {
            users: body.user_ids.map((id) => ({
              avatar: "",
              email: `${id}@example.com`,
              id,
              name: resolveRequestCount === 1 ? "Old Bob" : "New Bob",
              nickname: "",
              online: false,
              phone: "",
              type: "user",
              updated_at:
                resolveRequestCount === 1
                  ? "2026-07-09T01:00:00Z"
                  : "2026-07-09T01:00:01Z",
            })),
          },
          success: true,
        })
        if (resolveRequestCount > 1) return Promise.resolve(response)
        return new Promise<Response>((resolve) => {
          releaseFirstResponse = () => resolve(response)
        })
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter initialEntries={["/tasks/project-1/task-1"]}>
        <ClientDataProvider>
          <UserDirectoryProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    act(() => screen.getByRole("button", { name: "resolve users" }).click())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    act(() => screen.getByRole("button", { name: "invalidate user" }).click())
    await act(async () => {
      releaseFirstResponse()
      await vi.advanceTimersByTimeAsync(50)
    })

    expect(resolveRequestCount).toBe(2)
    expect(screen.getByTestId("resolved-user")).toHaveTextContent("New Bob")
  })

  it("removes an archived topic from the conversation list immediately", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(
          jsonResponse(
            createConversationsResponse([createTopicConversationResponse()])
          )
        )
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter>
        <ClientDataProvider>
          <TopicArchiveProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(screen.getByTestId("topic-count")).toHaveTextContent("1")
    act(() => screen.getByRole("button", { name: "archive topic" }).click())
    expect(screen.getByTestId("topic-count")).toHaveTextContent("0")
  })

  it("WS 回执出现后，迟到的发送确认不会让表情消失", async () => {
    vi.useFakeTimers()
    let clientMessageId = ""
    let releaseSendResponse!: () => void
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/client/me") return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      if (url === "/api/client/contacts") return Promise.resolve(jsonResponse(createContactsResponse()))
      if (url === "/api/client/projects?limit=100") return Promise.resolve(jsonResponse(createProjectsResponse()))
      if (url === "/api/client/conversations") {
        return Promise.resolve(jsonResponse(createConversationsResponse([createConversationResponse("conversation-1")])))
      }
      if (url === "/api/client/conversations/conversation-1/messages" && init?.method === "POST") {
        clientMessageId = JSON.parse(String(init.body)).client_message_id
        return new Promise<Response>((resolve) => {
          releaseSendResponse = () => resolve(jsonResponse({
            success: true,
            data: {
              message: {
                ...createMessagesResponse().data.messages[0],
                client_message_id: clientMessageId,
                reaction_version: 0,
                sender: { id: "user-1", type: "user" },
              },
            },
          }))
        })
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    }))
    render(
      <MemoryRouter>
        <ClientDataProvider>
          <ReceiptSendRaceProbe getClientMessageId={() => clientMessageId} />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    await act(async () => { screen.getByRole("button", { name: "send receipt message" }).click() })
    expect(clientMessageId).not.toBe("")
    await act(async () => { screen.getByRole("button", { name: "receive created message" }).click() })
    await act(async () => { screen.getByRole("button", { name: "receive App receipt" }).click() })
    expect(screen.getByTestId("receipt-send-state")).toHaveTextContent("1:👀")
    await act(async () => { releaseSendResponse() })
    expect(screen.getByTestId("receipt-send-state")).toHaveTextContent("1:👀")
  })

  it("recovers exact reactions for version gaps and loaded-conversation sync", async () => {
    vi.useFakeTimers()
    let snapshotRequestCount = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(
          jsonResponse(
            createConversationsResponse([
              createConversationResponse("conversation-1"),
            ])
          )
        )
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      if (
        url === "/api/client/conversations/conversation-1/messages?limit=20"
      ) {
        return Promise.resolve(jsonResponse(createMessagesResponse()))
      }
      if (
        url ===
        "/api/client/conversations/conversation-1/messages/reactions/query"
      ) {
        snapshotRequestCount += 1
        return Promise.resolve(
          jsonResponse(
            createReactionSnapshotsResponse(
              snapshotRequestCount === 1 ? 3 : 4,
              snapshotRequestCount === 1 ? "👍" : "🎉"
            )
          )
        )
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter>
        <ClientDataProvider>
          <ReactionSyncProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    await act(async () => {
      screen.getByRole("button", { name: "load messages" }).click()
    })
    expect(screen.getByTestId("reaction-state")).toHaveTextContent("1:none")

    await act(async () => {
      screen.getByRole("button", { name: "receive version gap" }).click()
    })
    expect(screen.getByTestId("reaction-state")).toHaveTextContent("3:👍")

    await act(async () => {
      screen.getByRole("button", { name: "sync loaded messages" }).click()
    })
    expect(screen.getByTestId("reaction-state")).toHaveTextContent("4:🎉")
    expect(snapshotRequestCount).toBe(2)
  })

  it("does not cache message bodies for an inactive unloaded conversation", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(
          jsonResponse(
            createConversationsResponse([
              createConversationResponse("conversation-1"),
            ])
          )
        )
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter>
        <ClientDataProvider>
          <IncomingMessageCacheProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    act(() => screen.getByRole("button", { name: "receive inactive" }).click())
    expect(screen.getByTestId("cached-message-count")).toHaveTextContent("0")

    act(() => screen.getByRole("button", { name: "receive active" }).click())
    expect(screen.getByTestId("cached-message-count")).toHaveTextContent("1")
  })

  it("keeps realtime messages out of a focused history window", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(
          jsonResponse(
            createConversationsResponse([
              createConversationResponse("conversation-1"),
            ])
          )
        )
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      if (
        url ===
        "/api/client/conversations/conversation-1/messages?limit=20&before_seq=11"
      ) {
        return Promise.resolve(
          jsonResponse(createMessagePageResponse(1, 10, false, true))
        )
      }
      if (
        url ===
        "/api/client/conversations/conversation-1/messages?limit=20&after_seq=10"
      ) {
        return Promise.resolve(
          jsonResponse(createMessagePageResponse(11, 20, true, true))
        )
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter>
        <ClientDataProvider>
          <FocusedHistoryProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    await act(async () => {
      screen.getByRole("button", { name: "focus history" }).click()
    })

    expect(screen.getByTestId("focused-history-state")).toHaveTextContent(
      "history:20:0:none"
    )
    act(() => screen.getByRole("button", { name: "receive latest" }).click())
    expect(screen.getByTestId("focused-history-state")).toHaveTextContent(
      "history:20:1:message-21"
    )
  })

  it("updates a parent topic preview without caching an unopened topic", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(
          jsonResponse(
            createConversationsResponse([
              createConversationResponse("parent-1"),
              createTopicConversationResponse(),
            ])
          )
        )
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter>
        <ClientDataProvider>
          <TopicPreviewCacheProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    act(() => screen.getByRole("button", { name: "seed topic" }).click())
    act(() =>
      screen.getByRole("button", { name: "receive topic reply" }).click()
    )

    expect(screen.getByTestId("topic-preview-reply-count")).toHaveTextContent(
      "1"
    )
    expect(screen.getByTestId("topic-cache-count")).toHaveTextContent("0")
  })

  it("enforces the retention limit after a message view is released", async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === "/api/client/me") {
        return Promise.resolve(jsonResponse(createCurrentUserResponse()))
      }
      if (url === "/api/client/contacts") {
        return Promise.resolve(jsonResponse(createContactsResponse()))
      }
      if (url === "/api/client/conversations") {
        return Promise.resolve(
          jsonResponse(
            createConversationsResponse([
              createConversationResponse("conversation-1"),
            ])
          )
        )
      }
      if (url === "/api/client/projects?limit=100") {
        return Promise.resolve(jsonResponse(createProjectsResponse()))
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    vi.stubGlobal("fetch", fetchMock)

    render(
      <MemoryRouter>
        <ClientDataProvider>
          <MessageRetentionProbe />
        </ClientDataProvider>
      </MemoryRouter>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    act(() => screen.getByRole("button", { name: "retain messages" }).click())
    act(() => screen.getByRole("button", { name: "add 301 messages" }).click())
    expect(screen.getByTestId("retained-message-count")).toHaveTextContent(
      "301"
    )

    act(() => screen.getByRole("button", { name: "release messages" }).click())
    act(() => screen.getByRole("button", { name: "add final message" }).click())

    expect(screen.getByTestId("retained-message-count")).toHaveTextContent(
      "300"
    )
    expect(screen.getByTestId("oldest-retained-seq")).toHaveTextContent("3")
  })
})

function FriendDirectoryProbe() {
  const { contactDirectoryMode, contacts, incomingFriendRequests } =
    useClientData()
  return (
    <>
      <output data-testid="directory-mode">{contactDirectoryMode}</output>
      <output data-testid="incoming-count">
        {incomingFriendRequests.length}
      </output>
      <output data-testid="friend-name">{contacts[0]?.name}</output>
    </>
  )
}

function createFriendRequestResponse(
  id: string,
  requesterUserId: string,
  addresseeUserId: string
) {
  return {
    addressee_user_id: addresseeUserId,
    created_at: "2026-08-11T00:00:00Z",
    handled_at: null,
    id,
    requester_user_id: requesterUserId,
    status: "pending",
    updated_at: "2026-08-11T00:00:00Z",
  }
}

function UserDirectoryProbe() {
  const { ensureUsers, invalidateUsers, usersById } = useClientData()
  return (
    <>
      <button
        onClick={() => {
          void ensureUsers(["user-2", "user-3"])
          void ensureUsers(["user-3"])
        }}
        type="button"
      >
        resolve users
      </button>
      <button
        onClick={() => invalidateUsers(["user-2"], "2026-07-09T01:00:01Z")}
        type="button"
      >
        invalidate user
      </button>
      <output data-testid="resolved-user">{usersById["user-2"]?.name}</output>
    </>
  )
}

function BootstrapPreloadProbe() {
  const { conversations, getConversationMessageState, getLatestCachedMessage } =
    useClientData()
  const preloadedCount = conversations.filter(
    (conversation) => getConversationMessageState(conversation.id)?.loaded
  ).length
  return (
    <>
      <div data-testid="preloaded-count">{preloadedCount}</div>
      <div data-testid="failed-loaded">
        {String(Boolean(getConversationMessageState("conversation-3")?.loaded))}
      </div>
      <div data-testid="latest-message">
        {getLatestCachedMessage?.("conversation-31")?.id}
      </div>
    </>
  )
}

function RestoreProbe() {
  const { conversations, refreshRestoredConversation, removeConversation } =
    useClientData()
  return (
    <>
      <span data-testid="restore-action-type">
        {typeof refreshRestoredConversation}
      </span>
      <span data-testid="conversation-ids">
        {conversations.map(({ id }) => id).join(",")}
      </span>
      <button onClick={() => removeConversation("old-conversation")}>
        remove cached
      </button>
      <button
        onClick={() => void refreshRestoredConversation("old-conversation")}
      >
        remote restored
      </button>
    </>
  )
}

function createDiscoveryContactsResponse(visible: boolean) {
  const base = createContactsResponse()
  return { ...base, data: { ...base.data, user_ids: visible ? ["user-2"] : [], apps: visible ? [{ id: "new-app", type: "app", name: "New app", description: "", avatar: "", creator_user_id: null, online: false }] : [] } }
}

function createDiscoveryUsersResponse(init?: RequestInit) {
  const body = JSON.parse(String(init?.body)) as { user_ids: string[] }
  return { success: true, data: { users: body.user_ids.map((id) => ({ id, type: "user", name: "New user", nickname: "", email: `${id}@example.com`, phone: "", avatar: "", online: false, last_online_at: null, updated_at: "2026-10-14T00:00:00Z" })) } }
}

function DirectoryDiscoveryProbe() {
  const { applyEntitySnapshot, contacts, contactApps, ensureUsers, getUser, refreshContacts } = useClientData()
  function applyUser(revision: number) {
    const profile = getUser("user-2")
    if (!profile) return
    applyEntitySnapshot({ users: [{ ...profile, online: false, entityRevision: revision, updatedAt: "2026-10-14T00:00:00Z" }], apps: [], groups: [], conversations: [], removed: [], versions: { "user:user-2": revision } }, [{ type: "user", id: "user-2" }], () => true)
  }
  return <>
    <button onClick={() => void refreshContacts()}>refresh directory</button>
    <button onClick={() => void refreshContacts({ forceUsers: true })}>refresh fresh profiles</button>
    <button onClick={() => applyUser(3)}>apply user revision 3</button>
    <button onClick={() => applyUser(4)}>apply user revision 4</button>
    <output data-testid="directory-user-version">{getUser("user-2")?.entityRevision}:{String(getUser("user-2")?.online)}</output>
    <button onClick={() => void ensureUsers(["user-2"])}>lookup inactive user</button>
    <button onClick={() => applyEntitySnapshot({ users: [], apps: [], groups: [], conversations: [], removed: [], versions: {} }, [{ type: "user", id: "user-1" }], () => true)}>change directory metadata</button>
    <output data-testid="directory-users">{contacts.map(({ id, name }) => `${id}:${name}`).join(",")}</output>
    <output data-testid="directory-apps">{contactApps.map(({ id }) => id).join(",")}</output>
  </>
}

function EntitySnapshotProbe() {
  const { applyEntitySnapshot, getConversation, updateConversationLastReadSeq, updateConversationPinned } = useClientData()
  const conversation = getConversation("group-1")
  function apply(revision: number) {
    if (!conversation) return
    applyEntitySnapshot({
      users: [], apps: [], groups: [], removed: [], versions: { "group:group-1": revision },
      conversations: [{ ...conversation, entityRevision: revision, avatar: revision === 3 ? "new.webp" : "old.webp",
        members: [{ id: "user-1", type: "user", avatar: "", email: "", name: "User", nickname: "", phone: "", role: revision === 3 ? "admin" : "member" }],
        lastMessageSeq: 1, lastReadSeq: 0, pinned: false }],
    }, [{ type: "group", id: "group-1" }], () => true)
  }
  return <>
    <button onClick={() => { updateConversationLastReadSeq("group-1", 8); updateConversationPinned("group-1", true) }}>prepare local state</button>
    <button onClick={() => apply(3)}>apply entity permissions</button>
    <button onClick={() => apply(2)}>apply old entity permissions</button>
    <div data-testid="entity-state">{conversation?.members?.[0]?.role}:{conversation?.avatar}:{conversation?.lastReadSeq}:{String(conversation?.pinned)}</div>
  </>
}

function ConversationCount() {
  const { conversations } = useClientData()

  return <div data-testid="conversation-count">{conversations.length}</div>
}

function TopicArchiveProbe() {
  const { conversations, updateMessageTopic } = useClientData()

  return (
    <>
      <button
        aria-label="archive topic"
        onClick={() =>
          updateMessageTopic?.("parent-1", "message-1", {
            archived: true,
            conversationId: "topic-1",
          })
        }
        type="button"
      />
      <div data-testid="topic-count">{conversations.length}</div>
    </>
  )
}

function ReactionSyncProbe() {
  const {
    ensureConversationMessages,
    getConversationMessageState,
    handleIncomingMessageReactionsUpdate,
    syncLoadedConversationMessages,
  } = useClientData()
  const message = getConversationMessageState("conversation-1").messages[0]

  return (
    <>
      <button
        aria-label="load messages"
        onClick={() => ensureConversationMessages("conversation-1")}
        type="button"
      />
      <button
        aria-label="receive version gap"
        onClick={() =>
          handleIncomingMessageReactionsUpdate({
            actorReacted: true,
            actorText: "👍",
            actorUserId: "user-2",
            conversationId: "conversation-1",
            messageId: "message-1",
            reactionVersion: 3,
            reactions: [
              {
                count: 2,
                text: "👍",
                users: [
                  { id: "user-1", name: "Me" },
                  { id: "user-2", name: "Alice" },
                ],
              },
            ],
          })
        }
        type="button"
      />
      <button
        aria-label="sync loaded messages"
        onClick={() => syncLoadedConversationMessages()}
        type="button"
      />
      <div data-testid="reaction-state">
        {message
          ? `${message.reactionVersion}:${message.reactions[0]?.text ?? "none"}`
          : "unloaded"}
      </div>
    </>
  )
}

function ReceiptSendRaceProbe({ getClientMessageId }: { getClientMessageId: () => string }) {
  const {
    getConversationMessageState,
    handleIncomingConversationMessage,
    handleIncomingMessageReactionsUpdate,
    sendConversationText,
  } = useClientData()
  const message = getConversationMessageState("conversation-1").messages.find((item) => item.id === "message-1")
  return (
    <>
      <button aria-label="send receipt message" onClick={() => void sendConversationText("conversation-1", "hello")} />
      <button aria-label="receive created message" onClick={() => handleIncomingConversationMessage({
        ...createProbeMessage("message-1", "conversation-1", 1),
        clientMessageId: getClientMessageId(),
        sender: { id: "user-1", type: "user" },
      }, { activeConversationId: "conversation-1", visible: true })} />
      <button aria-label="receive App receipt" onClick={() => handleIncomingMessageReactionsUpdate({
        actorReacted: true, actorText: "👀", actorUserId: "", actorAppId: "assistant",
        conversationId: "conversation-1", messageId: "message-1", reactionVersion: 1,
        reactions: [{ text: "👀", count: 1, users: [{ id: "assistant", name: "助手", type: "app" }] }],
      })} />
      <div data-testid="receipt-send-state">
        {message ? `${message.reactionVersion}:${message.reactions[0]?.text ?? "none"}` : "unconfirmed"}
      </div>
    </>
  )
}

function IncomingMessageCacheProbe() {
  const { getConversationMessageState, handleIncomingConversationMessage } =
    useClientData()
  const messageCount =
    getConversationMessageState("conversation-1").messages.length

  function receiveMessage(id: string, activeConversationId: string) {
    handleIncomingConversationMessage(
      {
        body: { content: id, type: "text" },
        clientMessageId: `client-${id}`,
        conversationId: "conversation-1",
        createdAt: "2026-07-23T00:00:00Z",
        id,
        reactionVersion: 0,
        reactions: [],
        sender: { id: "user-2", type: "user" },
        seq: id === "message-1" ? 1 : 2,
      },
      { activeConversationId, visible: true }
    )
  }

  return (
    <>
      <button
        aria-label="receive inactive"
        onClick={() => receiveMessage("message-1", "conversation-2")}
        type="button"
      />
      <button
        aria-label="receive active"
        onClick={() => receiveMessage("message-2", "conversation-1")}
        type="button"
      />
      <div data-testid="cached-message-count">{messageCount}</div>
    </>
  )
}

function FocusedHistoryProbe() {
  const {
    focusConversationMessage,
    getConversationMessageState,
    getLatestCachedMessage,
    handleIncomingConversationMessage,
  } = useClientData()
  const state = getConversationMessageState("conversation-1")

  return (
    <>
      <button
        aria-label="focus history"
        onClick={() =>
          void focusConversationMessage("conversation-1", {
            messageId: "message-10",
            seq: 10,
          })
        }
        type="button"
      />
      <button
        aria-label="receive latest"
        onClick={() =>
          handleIncomingConversationMessage(
            createProbeMessage("message-21", "conversation-1", 21),
            { activeConversationId: "conversation-1", visible: true }
          )
        }
        type="button"
      />
      <div data-testid="focused-history-state">
        {state.viewMode}:{state.messages.length}:
        {state.pendingLatestMessageCount}:
        {getLatestCachedMessage?.("conversation-1")?.id ?? "none"}
      </div>
    </>
  )
}

function TopicPreviewCacheProbe() {
  const {
    getConversationMessageState,
    handleIncomingConversationMessage,
    mergeIncomingConversationMessage,
  } = useClientData()
  const parentState = getConversationMessageState("parent-1")
  const topicState = getConversationMessageState("topic-1")

  return (
    <>
      <button
        aria-label="seed topic"
        onClick={() =>
          mergeIncomingConversationMessage(
            {
              body: { content: "source", type: "text" },
              clientMessageId: "client-source",
              conversationId: "parent-1",
              createdAt: "2026-07-23T00:00:00Z",
              id: "message-1",
              reactionVersion: 0,
              reactions: [],
              sender: { id: "user-1", type: "user" },
              seq: 1,
              topic: {
                archived: false,
                conversationId: "topic-1",
                recentReplies: [],
              },
            },
            { markLoaded: true, updateList: false }
          )
        }
        type="button"
      />
      <button
        aria-label="receive topic reply"
        onClick={() =>
          handleIncomingConversationMessage(
            createProbeMessage("topic-reply-1", "topic-1", 1),
            { activeConversationId: "parent-1", visible: true }
          )
        }
        type="button"
      />
      <div data-testid="topic-preview-reply-count">
        {parentState.messages[0]?.topic?.recentReplies.length ?? 0}
      </div>
      <div data-testid="topic-cache-count">{topicState.messages.length}</div>
    </>
  )
}

function MessageRetentionProbe() {
  const {
    getConversationMessageState,
    mergeIncomingConversationMessage,
    registerConversationMessageView,
  } = useClientData()
  const releaseViewRef = React.useRef<(() => void) | null>(null)
  const state = getConversationMessageState("conversation-1")

  function mergeMessage(seq: number) {
    mergeIncomingConversationMessage(
      createProbeMessage(`message-${seq}`, "conversation-1", seq),
      { markLoaded: true, updateList: false }
    )
  }

  return (
    <>
      <button
        aria-label="retain messages"
        onClick={() => {
          releaseViewRef.current ??=
            registerConversationMessageView("conversation-1")
        }}
        type="button"
      />
      <button
        aria-label="add 301 messages"
        onClick={() => {
          for (let seq = 1; seq <= 301; seq += 1) {
            mergeMessage(seq)
          }
        }}
        type="button"
      />
      <button
        aria-label="release messages"
        onClick={() => {
          releaseViewRef.current?.()
          releaseViewRef.current = null
        }}
        type="button"
      />
      <button
        aria-label="add final message"
        onClick={() => mergeMessage(302)}
        type="button"
      />
      <div data-testid="retained-message-count">{state.messages.length}</div>
      <div data-testid="oldest-retained-seq">{state.messages[0]?.seq ?? 0}</div>
    </>
  )
}

function createProbeMessage(id: string, conversationId: string, seq: number) {
  return {
    body: { content: id, type: "text" as const },
    clientMessageId: `client-${id}`,
    conversationId,
    createdAt: `2026-07-23T00:00:${String(seq % 60).padStart(2, "0")}Z`,
    id,
    reactionVersion: 0,
    reactions: [],
    sender: { id: "user-2", type: "user" as const },
    seq,
  }
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: {
      "Content-Type": "application/json",
    },
    status: 200,
  })
}

function createCurrentUserResponse() {
  return {
    data: {
      user: {
        created_at: "2026-07-09T00:00:00Z",
        email: "me@example.com",
        id: "user-1",
        name: "Me",
      },
    },
    success: true,
  }
}

function createContactsResponse() {
  return {
    data: {
      apps: [],
      directory_mode: "organization",
      groups: [],
      user_ids: [],
    },
    success: true,
  }
}

function createConversationsResponse(conversations: unknown[]) {
  return {
    data: {
      conversations,
    },
    success: true,
  }
}

function createProjectsResponse() {
  return {
    data: {
      next_cursor: null,
      personal_project: {
        avatar: "",
        created_at: "2026-07-09T00:00:00Z",
        current_user_role: "owner",
        description: "",
        group_count: 0,
        id: "personal-project-1",
        is_personal: true,
        member_count: 1,
        name: "个人工作区",
        owner: {
          avatar: "",
          id: "user-1",
          name: "Me",
          nickname: "",
        },
        task_counts: {
          canceled: 0,
          done: 0,
          in_progress: 0,
          todo: 0,
          total: 0,
        },
        updated_at: "2026-07-09T00:00:00Z",
      },
      projects: [],
    },
    success: true,
  }
}

function createMessagesResponseFor(conversationId: string) {
  const response = createMessagesResponse()
  response.data.messages[0].conversation_id = conversationId
  response.data.messages[0].id = `message-${conversationId}`
  return response
}

function createMessagesResponse() {
  return {
    data: {
      messages: [
        {
          body: { content: "hello", type: "text" },
          client_message_id: "client-message-1",
          conversation_id: "conversation-1",
          created_at: "2026-07-21T00:00:00Z",
          id: "message-1",
          reaction_version: 1,
          reactions: [],
          sender: { id: "user-2", type: "user" },
          seq: 1,
        },
      ],
      page: {
        has_more_after: false,
        has_more_before: false,
        limit: 20,
        newest_seq: 1,
        oldest_seq: 1,
      },
    },
    success: true,
  }
}

function createMessagePageResponse(
  firstSeq: number,
  lastSeq: number,
  hasMoreBefore: boolean,
  hasMoreAfter: boolean
) {
  return {
    data: {
      messages: Array.from({ length: lastSeq - firstSeq + 1 }, (_, index) => {
        const seq = firstSeq + index
        return {
          body: { content: `message-${seq}`, type: "text" },
          client_message_id: `client-message-${seq}`,
          conversation_id: "conversation-1",
          created_at: `2026-07-21T00:00:${String(seq).padStart(2, "0")}Z`,
          id: `message-${seq}`,
          reaction_version: 0,
          reactions: [],
          sender: { id: "user-2", type: "user" },
          seq,
        }
      }),
      page: {
        has_more_after: hasMoreAfter,
        has_more_before: hasMoreBefore,
        limit: 20,
        newest_seq: lastSeq,
        oldest_seq: firstSeq,
      },
    },
    success: true,
  }
}

function createReactionSnapshotsResponse(version: number, text: string) {
  return {
    data: {
      conversation_id: "conversation-1",
      snapshots: [
        {
          message_id: "message-1",
          reaction_version: version,
          reactions: [
            {
              count: 1,
              reacted_by_me: true,
              text,
              users: [{ id: "user-1", name: "Me" }],
            },
          ],
        },
      ],
    },
    success: true,
  }
}

function createConversationResponse(id: string) {
  return {
    created_at: "2026-07-09T00:00:00Z",
    id,
    name: id,
    type: "direct",
  }
}

function createTopicConversationResponse() {
  return {
    created_at: "2026-07-09T00:00:00Z",
    id: "topic-1",
    name: "Topic",
    type: "topic",
    topic: {
      archived: false,
      parent_conversation_id: "parent-1",
      parent_conversation_name: "Parent",
      parent_conversation_type: "group",
      participating: true,
      source_message_id: "message-1",
      source_message_seq: 1,
      source_sender: {
        avatar: "/avatars/alice.webp",
        id: "user-1",
        name: "Alice",
        type: "user",
      },
    },
  }
}

describe("meeting card application synchronization", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  it.each([false, true])("replays cards without sparse history and protects delayed pages: %s", async (delayed) => {
    vi.useFakeTimers()
    const conversationId = "11111111-1111-4111-8111-111111111111"
    const sessionId = "22222222-2222-4222-8222-222222222222"
    const base = createMessagePageResponse(500, 519, true, false)
    for (const message of base.data.messages) message.conversation_id = conversationId
    const started = { ...base.data.messages[0], body: { type: "card", title: "视频会议", description: "开始", url: `/meetings/${sessionId}`,
      rtc: { session_id: sessionId, purpose: "meeting_started", version: 1, kind: "meeting", media_mode: "video" } } }
    const ended = { ...started, body: { ...started.body, description: "结束", rtc: { ...started.body.rtc, purpose: "session_ended", version: 2, duration_seconds: 125 } } }
    const outside = [490, 900].map((seq) => ({ ...ended, id: `message-${seq}`, client_message_id: `client-message-${seq}`, seq }))
    const page = { ...base, data: { ...base.data, messages: [started, ...base.data.messages.slice(1)] } }
    const requests: string[] = []
    const beforeSeqs: number[] = []
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      requests.push(url)
      if (url === "/api/client/me") return jsonResponse(createCurrentUserResponse())
      if (url === "/api/client/conversations") return jsonResponse(createConversationsResponse([{ ...createConversationResponse(conversationId), last_message_seq: 519, unread_count: 0 }]))
      if (url === "/api/client/projects?limit=100") return jsonResponse(createProjectsResponse())
      if (url === "/api/client/contacts") return jsonResponse(createDiscoveryContactsResponse(true))
      if (url === "/api/client/users/resolve") return jsonResponse(createDiscoveryUsersResponse(init))
      if (url.startsWith(`/api/client/conversations/${conversationId}/messages?`)) {
        const before = Number(new URL(url, "https://example.test").searchParams.get("before_seq"))
        if (!before) return jsonResponse(page)
        beforeSeqs.push(before)
        const older = createMessagePageResponse(before - 20, before - 1, true, true)
        for (const message of older.data.messages) message.conversation_id = conversationId
        if (before === 500) {
          older.data.messages = older.data.messages.map((message) => message.seq === 490
            ? { ...message, body: { ...started.body } } as unknown as typeof message : message)
          if (delayed) await pending
        }
        return jsonResponse(older)
      }
      if (url.includes("/reactions")) return jsonResponse({ success: true, data: { snapshots: [] } })
      if (url.startsWith("/api/client/v2/sync/state?")) return jsonResponse({ success: true, data: { conversations: [{ id: conversationId, last_event_seq: 3 }] } })
      if (url.endsWith("/v2/sync/events")) return jsonResponse({ success: true, data: { conversations: [{ id: conversationId, events: [500, 490, 900].map((message_seq, index) => ({ seq: index + 1, message_seq })), next_seq: 3, through_seq: 3 }] } })
      if (url.endsWith("/v2/sync/messages")) {
        expect(JSON.parse(String(init?.body))).toEqual({ conversations: [{ id: conversationId, seqs: [500, 490, 900] }] })
        return jsonResponse({ success: true, data: { conversations: [{ id: conversationId, messages: [ended, ...outside] }] } })
      }
      throw new Error(`unexpected request: ${url}`)
    }))
    function Probe() {
      const client = useClientData()
      const state = client.getConversationMessageState(conversationId)
      const body = state.messages.find((message) => message.seq === 500)?.body
      return <>
        <button onClick={() => client.ensureConversationMessages(conversationId)}>load meeting history</button>
        <button onClick={() => client.syncLoadedConversationMessages()}>reconnect meetings</button>
        <button onClick={() => client.loadBeforeConversationMessages(conversationId)}>load older history</button>
        <span data-testid="older-phase">{state.messages.find((message) => message.seq === 490)?.body.type === "card" ? (state.messages.find((message) => message.seq === 490)?.body as typeof ended.body).rtc.purpose : "unloaded"}</span>
        <span data-testid="meeting-phase">{body?.type === "card" ? `${body.rtc?.purpose}:${body.rtc?.duration_seconds ?? 0}` : "unloaded"}</span>
        <span data-testid="meeting-window">{state.messages.length}:{state.page?.oldestSeq}:{state.page?.newestSeq}:{state.messages[0]?.seq}:{state.messages.at(-1)?.seq}</span>
      </>
    }
    render(<MemoryRouter initialEntries={["/chat"]}><ClientDataProvider><Probe /></ClientDataProvider></MemoryRouter>)
    await act(async () => vi.advanceTimersByTimeAsync(0))
    fireEvent.click(screen.getByText("load meeting history"))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByTestId("meeting-phase")).toHaveTextContent("meeting_started:0")
    if (delayed) {
      fireEvent.click(screen.getByText("load older history"))
      await act(async () => vi.advanceTimersByTimeAsync(0))
    }
    fireEvent.click(screen.getByText("reconnect meetings"))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByTestId("meeting-phase")).toHaveTextContent("session_ended:125")
    expect(screen.getByTestId("meeting-window")).toHaveTextContent("20:500:519:500:519")
    if (delayed) await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0) })
    else {
      fireEvent.click(screen.getByText("load older history"))
      await act(async () => vi.advanceTimersByTimeAsync(0))
    }
    expect(screen.getByTestId("older-phase")).toHaveTextContent("session_ended")
    expect(screen.getByTestId("meeting-window")).toHaveTextContent("40:480:519:480:519")
    fireEvent.click(screen.getByText("load older history"))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(beforeSeqs).toEqual([500, 480])
    expect(screen.getByTestId("meeting-window")).toHaveTextContent("60:460:519:460:519")
    fireEvent.click(screen.getByText("reconnect meetings"))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(requests.filter((url) => url.endsWith("/v2/sync/events"))).toHaveLength(1)
  })
})
