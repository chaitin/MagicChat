import { useEffect, useMemo, useState } from "react"
import { Keyboard, Modal, View } from "react-native"
import { useRouter } from "expo-router"
import { buildEntityDetailHref } from "@/navigation/entity-details"
import { PresenceWatch } from "@/features/contacts/live-presence"
import { ContentState } from "@/components/feedback/content-state"
import { InlineError } from "@/components/feedback/inline-error"
import type { EntityReference } from "@/domain/entities/entity-profile"
import { buildGlobalSearchResults } from "@/features/search/search-model"
import type { ClientConversation } from "@/core/models"
import { SearchView } from "@/features/search/search-view"
import { SearchResultList } from "@/features/search/search-result-list"
import { XGUIButton } from "@/xgui"
import type { ConversationSnapshot, SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { sdkConversationItems } from "@/features/messages/sdk-conversation-model"
import { SDKDirectory } from "@/features/contacts/directory/directory-screen"
import { useDirectory } from "@/features/contacts/directory/directory-browser"
import { ProjectDetail, useSDKProjects } from "@/features/projects/sdk-office"
import {
  findCloudMessages,
  findMessages,
  messageResults,
  validCloudKeyword,
  type MessageHit,
} from "@/features/conversation/history/message-search"
import { LocatedMessages } from "@/features/conversation/history/located-messages"

type Props = {
  inline?: boolean
  session: SDKSession
  onClose: () => void
  onOpen: (conversation: ClientConversation, messageId?: string) => void
}

export function SDKMessageSearch(props: Props) {
  const [keyword, setKeyword] = useState("")
  const [cloud, setCloud] = useState(false)
  const directory = useDirectory(props.session.client.contacts, true, "search")
  const projects = useSDKProjects(props.session.client)
  const query = keyword.trim()
  function close() {
    Keyboard.dismiss()
    props.onClose()
  }
  const view = (
    <SearchView
      keyword={keyword}
      onChange={(value) => {
        setCloud(false)
        setKeyword(value)
      }}
      onCancel={close}
    >
      {validCloudKeyword(query) ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 8, alignItems: "flex-start" }}>
          <XGUIButton
            size="mini"
            variant="secondary"
            onPress={() => {
              Keyboard.dismiss()
              setCloud(!cloud)
            }}
          >
            {cloud ? "返回本地搜索" : "搜索云端消息"}
          </XGUIButton>
        </View>
      ) : null}
      {query ? (
        <Matches
          {...props}
          projects={projects}
          directory={directory}
          key={(cloud ? "cloud:" : "local:") + query}
          query={query}
          cloud={cloud}
        />
      ) : null}
    </SearchView>
  )
  return props.inline ? (
    view
  ) : (
    <Modal visible onRequestClose={close}>
      {view}
    </Modal>
  )
}

function Matches({
  inline,
  session: { client, account },
  query,
  cloud,
  directory,
  projects,
  onOpen,
  onClose,
}: Props & {
  query: string
  cloud: boolean
  directory: ReturnType<typeof useDirectory>
  projects: ReturnType<typeof useSDKProjects>
}) {
  const [rows, setRows] = useState<ConversationSnapshot[]>()
  const [hits, setHits] = useState<MessageHit[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [next, setNext] = useState<string | null>()
  const [failed, setFailed] = useState(false)
  const [focus, setFocus] = useState("")
  const [projectId, setProjectId] = useState("")
  const router = useRouter()
  const [entity, setEntity] = useState<EntityReference | null>(null)
  const [server] = useState(() => sdkAvatarServer(account))
  useEffect(() => {
    const stop = client.conversations.watch({}, setRows, () => {
      setRows([])
      setFailed(true)
    })
    const unsubscribe = client.subscribe(({ name, data: event }) => {
      if (name === "messages.changed" && event?.removedSeqs?.length)
        setHits((prev) =>
          prev.filter(
            (hit) => hit.conversationId !== event.conversationId || !event.removedSeqs?.includes(hit.seq),
          ),
        )
      if ((name === "conversations.changed" && event?.removed?.length) || name === "members.revoked") {
        const removed = new Set(name === "members.revoked" ? [event.groupId] : event.removed)
        setRows((prev) => prev?.filter((row) => !removed.has(row.id) && !removed.has(row.parentId ?? "")))
      }
    })
    return () => {
      stop()
      unsubscribe()
    }
  }, [client])
  // 定位补拉和表情变化也会发送 changed；只在本地确认原消息已不可见时删除命中。
  useEffect(
    () =>
      client.subscribe(({ name, data: event }) => {
        if (name !== "messages.changed") return
        for (const hit of hits) {
          if (hit.conversationId !== event.conversationId || !event.ids?.includes(hit.id)) continue
          void client.messages
            .get(hit.id)
            .catch(() => null)
            .then((row) => {
              if (!row || row.revoked_at || row.conversationId !== hit.conversationId)
                setHits((prev) => prev.filter((item) => item !== hit))
            })
        }
      }),
    [client, hits],
  )
  useEffect(() => {
    const cancel = new AbortController()
    const timer = setTimeout(
      () => {
        const request = cloud
          ? findCloudMessages(client.messages, query, cancel.signal)
          : findMessages(client.messages, query, cursor, cancel.signal)
        void request.then(
          (page) => {
            if (cancel.signal.aborted) return
            setHits((old) => (cursor ? [...old, ...page.hits] : page.hits))
            setNext(page.next)
          },
          () => {
            if (!cancel.signal.aborted) setFailed(true)
          },
        )
      },
      cloud || cursor ? 0 : 250,
    )
    return () => {
      clearTimeout(timer)
      cancel.abort()
    }
  }, [client, cursor, query, cloud])
  const results = useMemo(() => messageResults(rows ?? [], hits), [rows, hits])
  const local = useMemo(
    () =>
      cloud
        ? []
        : buildGlobalSearchResults({
            contacts: directory.contacts ?? { users: [], groups: [], apps: [] },
            currentUserId: account.userId,
            keyword: query,
            conversations: sdkConversationItems(rows ?? [], account.userId).map((item) => item.conversation),
            personalProject: projects.page?.personalProject ?? null,
            projects: projects.page?.projects ?? [],
          }),
    [cloud, rows, query, directory.contacts, projects.page, account.userId],
  )
  const current = results.find((item) => item.key === focus)
  function enter(card: ClientConversation) {
    Keyboard.dismiss()
    setFocus("")
    setEntity(null)
    if (!inline) onClose()
    onOpen(card)
  }
  if (failed && cloud) return <ContentState message="云端搜索失败，请检查网络或返回本地搜索。" />
  if (!failed && !local.length && (!rows || (next === undefined && !cursor)))
    return <ContentState loading message="正在搜索聊天记录" />
  return (
    <>
      {!cloud ? (
        <InlineError
          message={
            failed
              ? "本机消息搜索失败，其他结果仍可查看。"
              : projects.failed
                ? "项目加载失败，其他结果仍可查看。"
                : directory.errorMessage
          }
        />
      ) : null}
      <PresenceWatch.Provider value={client.presence.watch}>
        <SearchResultList
          currentUser={{
            ...account.user,
            email: "",
            phone: "",
            createdAt: "",
            lastOnlineAt: null,
            status: "active",
          }}
          showPresence={false}
          server={server}
          results={[...local, ...results]}
          onProjectPress={(id) => {
            Keyboard.dismiss()
            setProjectId(id)
          }}
          onResultPress={(item) => {
            Keyboard.dismiss()
            if (item.type === "contact") {
              const ref = { id: item.contact.id, type: item.contact.type }
              if (inline) router.push(buildEntityDetailHref(ref))
              else setEntity(ref)
              return
            }
            if (item.type === "conversation") {
              if (item.message && inline) onOpen(item.conversation, item.message.id)
              else if (item.message) setFocus(item.key)
              else enter(item.conversation)
            }
          }}
          footer={
            <>
              {!cloud && projects.page?.nextCursor ? (
                <XGUIButton disabled={projects.loading} variant="secondary" onPress={projects.more}>
                  搜索更多项目
                </XGUIButton>
              ) : null}
              {!failed && next !== null ? (
                <XGUIButton
                  variant="secondary"
                  disabled={!next}
                  onPress={() => {
                    if (next) {
                      setCursor(next)
                      setNext(undefined)
                    }
                  }}
                >
                  更多聊天记录
                </XGUIButton>
              ) : null}
            </>
          }
        />
      </PresenceWatch.Provider>
      {projectId ? <ProjectDetail id={projectId} client={client} onBack={() => setProjectId("")} /> : null}
      {entity ? (
        <SDKDirectory
          session={{ client, account }}
          entity={entity}
          onClose={() => setEntity(null)}
          onConversation={enter}
        />
      ) : null}
      {current ? (
        <LocatedMessages
          session={{ client, account }}
          conversation={current.conversation}
          messageId={current.message.id}
          onNavigate={enter}
          onClose={() => setFocus("")}
          onOpen={() => enter(current.conversation)}
        />
      ) : null}
    </>
  )
}
