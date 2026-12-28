import { useIsFocused } from "expo-router"
import { createContext, useContext, useMemo, type ReactNode } from "react"
import { View } from "react-native"
import type { SDKClient } from "@/adapters/sdk/contracts"
import { needsVerification } from "@/application/session/accounts"
import { Text } from "@/components/mi-sans-text"
import type { ClientStickerMessageBody } from "@/core/models"
import { useXGUITheme } from "@/xgui"
import { StickerImage, useStickerForeground } from "./sticker-image"
import type { StickerAPI } from "./sticker-resources"

type Viewport = { api?: Pick<StickerAPI, "acquireImage">; visible: ReadonlySet<string> }
const StickerContext = createContext<Viewport | null>(null)

// 每个列表使用自己的可见消息 ID。原图按消息持有，不借用面板的缩略图或别的页面的 URI。
export function StickerViewport({ client, visible, active, children }: {
  client: Pick<SDKClient, "stickers" | "subscribe">
  visible: ReadonlySet<string>
  active: boolean
  children: ReactNode
}) {
  const focused = useIsFocused()
  const foreground = useStickerForeground()
  const api = needsVerification(client) ? undefined : client.stickers
  const value = useMemo(() => ({ api, visible }), [api, visible])
  return (
    <StickerContext.Provider value={active && focused && foreground ? value : null}>
      {children}
    </StickerContext.Provider>
  )
}

export function StickerMessage({ body, messageId, onLongPress }: {
  body: ClientStickerMessageBody
  messageId: string
  onLongPress?: () => void
}) {
  const viewport = useContext(StickerContext)
  const { colors } = useXGUITheme()
  return (
    <View style={{ width: 120, maxWidth: "100%", aspectRatio: 1 }}>
      {viewport?.visible.has(messageId) ? (
        viewport.api ? (
          <StickerImage
            api={viewport.api}
            id={body.stickerId}
            label={body.summary || "表情"}
            variant="original"
            onLongPress={onLongPress}
          />
        ) : <Text style={{ color: colors.textSecondary }}>{body.summary || "[表情]"}</Text>
      ) : null}
    </View>
  )
}
