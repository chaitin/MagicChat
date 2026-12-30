import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { AppState } from "react-native"
import type { ClientConversation } from "@/core/models"
import type { SDKClient } from "@/adapters/sdk/contracts"

export function useChatStatus(
  client: Pick<SDKClient, "subscribe" | "typing"> & { presence: Pick<SDKClient["presence"], "watch"> },
  card: ClientConversation,
  visible: boolean,
  writable: boolean,
) {
  const [incoming, setIncoming] = useState("")
  const [online, setOnline] = useState<boolean | null>(null)
  const input = useRef<(typing: boolean) => void>(() => {})
  const peer = card.members?.[0]
  const peerId = peer?.id,
    peerType = peer?.type
  const id = card.id
  const supported = card.type === "direct" || card.type === "app"
  useEffect(() => {
    if (!supported || !visible || !peerId || !peerType) return
    let live = true
    const stopPresence = client.presence.watch(peerType, peerId, (state) => {
      if (live) setOnline(state.online)
    })
    const stopTyping = client.typing.watch(id, (state) => {
      if (!live) return
      setIncoming(
        state &&
          state.conversationId === id &&
          state.sender.id === peerId &&
          state.sender.type === peerType &&
          state.expiresAt > Date.now()
          ? state.status
          : "",
      )
    })
    return () => {
      live = false
      stopPresence()
      stopTyping()
    }
  }, [supported, visible, client, id, peerId, peerType])

  useLayoutEffect(() => {
    if (!supported || !visible || !writable) return
    let started = false,
      version = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      version++
      if (started) void client.typing.stop(id).catch(() => {})
      started = false
    }
    // SDK 自行续报；只在用户编辑时启动，不因载入草稿、重连或回前台而重放。
    input.current = (typing) => {
      if (!typing || AppState.currentState !== "active") {
        stop()
        return
      }
      clearTimeout(timer)
      timer = setTimeout(stop, 3000)
      if (started) return
      started = true
      const request = ++version
      void client.typing.start(id, "正在输入").catch(() => {
        if (request === version) started = false
      })
    }
    const off = client.subscribe((event) => {
      if (
        (event.name === "connection.changed" && event.data !== "ready") ||
        (event.name === "typing.failed" && event.data?.conversationId === id)
      )
        stop()
    })
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") stop()
    })
    return () => {
      input.current = () => {}
      sub.remove()
      off()
      stop()
    }
  }, [supported, visible, writable, client, id])
  const onTypingChange = useCallback((typing: boolean) => input.current(typing), [])
  const label = incoming || (online === null ? "" : online ? "在线" : "离线")
  return { onTypingChange, label: visible && supported && peer ? label : "", typing: Boolean(incoming) }
}
