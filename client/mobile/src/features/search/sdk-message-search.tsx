import { useEffect, useMemo, useRef, useState } from "react"
import { Keyboard, Modal } from "react-native"
import { useRouter } from "expo-router"
import { buildEntityDetailHref } from "@/navigation/entity-details"
import { PresenceWatch } from "@/features/contacts/live-presence"
import { ContentState } from "@/components/feedback/content-state"
import { InlineError } from "@/components/feedback/inline-error"
import type { EntityReference } from "@/domain/entities/entity-profile"
import { searchContacts } from "@/features/search/search-model"
import type { ClientConversation } from "@/core/models"
import { SearchView } from "@/features/search/search-view"
import { SearchResultList } from "@/features/search/search-result-list"
import { XGUILoadmore } from "@/xgui"
import type { ConversationSnapshot, SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { SDKDirectory } from "@/features/contacts/directory/directory-screen"
import { useDirectory } from "@/features/contacts/directory/directory-browser"
import { findMessages, messageResults, type MessageHit } from "@/features/conversation/history/message-search"
import { LocatedMessages } from "@/features/conversation/history/located-messages"

type Props = {
  inline?: boolean
  session: SDKSession
  onClose: () => void
  onOpen: (conversation: ClientConversation, messageId?: string) => void
}

export function SDKMessageSearch(props: Props) {
  const [keyword, setKeyword] = useState("")
  const directory = useDirectory(props.session.client.contacts, true, "search")
  const query = keyword.trim()
  function close() {
    Keyboard.dismiss()
    props.onClose()
  }
  const view = (
    <SearchView keyword={keyword} onChange={setKeyword} onCancel={close}>
      {query ? <Matches {...props} directory={directory} key={query} query={query} /> : null}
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
  directory,
  onOpen,
  onClose,
}: Props & {
  query: string
  directory: ReturnType<typeof useDirectory>
}) {
  const [rows, setRows] = useState<ConversationSnapshot[]>()
  const [hits, setHits] = useState<MessageHit[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [next, setNext] = useState<string | null>()
  const requested = useRef(new Set<string>())
  const [failed, setFailed] = useState(false)
  const [focus, setFocus] = useState("")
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
        void findMessages(client.messages, query, cursor, cancel.signal).then(
          (page) => {
            if (cancel.signal.aborted) return
            setHits((old) => (cursor ? [...old, ...page.hits] : page.hits))
            setNext(page.next && !requested.current.has(page.next) ? page.next : null)
          },
          () => {
            if (!cancel.signal.aborted) setFailed(true)
          },
        )
      },
      cursor ? 0 : 250,
    )
    return () => {
      clearTimeout(timer)
      cancel.abort()
    }
  }, [client, cursor, query])
  const results = useMemo(() => messageResults(rows ?? [], hits), [rows, hits])
  const contacts = useMemo(() => searchContacts(directory.contacts, query), [directory.contacts, query])
  const current = results.find((item) => item.key === focus)
  function loadMoreMessages() {
    // 同一次滑动可能连续触底；每个关键词的同一页只请求一次。
    if (failed || !next || requested.current.has(next)) return
    requested.current.add(next)
    setCursor(next)
    setNext(undefined)
  }
  function enter(card: ClientConversation) {
    Keyboard.dismiss()
    setFocus("")
    setEntity(null)
    if (!inline) onClose()
    onOpen(card)
  }
  if (!failed && !contacts.length && (!rows || (next === undefined && !cursor)))
    return <ContentState loading message="正在搜索聊天记录" />
  return (
    <>
      <InlineError message={failed ? "本机消息搜索失败，其他结果仍可查看。" : directory.errorMessage} />
      <PresenceWatch.Provider value={client.presence.watch}>
        <SearchResultList
          showPresence={false}
          server={server}
          results={[...contacts, ...results]}
          onResultPress={(item) => {
            Keyboard.dismiss()
            if (item.type === "contact") {
              const ref = { id: item.contact.id, type: item.contact.type }
              if (inline) router.push(buildEntityDetailHref(ref))
              else setEntity(ref)
              return
            }
            if (inline) onOpen(item.conversation, item.message.id)
            else setFocus(item.key)
          }}
          onEndReached={!failed && next ? loadMoreMessages : undefined}
          footer={!failed && cursor && next === undefined ? <XGUILoadmore>正在加载聊天记录</XGUILoadmore> : null}
        />
      </PresenceWatch.Provider>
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
