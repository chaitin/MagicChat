import { useCallback, useEffect, useRef, useState } from "react"
import type { ReactElement } from "react"
import type { Client, Sticker, StickerList } from "@sdk"
import {
  Heart,
  LoaderCircle,
  Smile,
  Sticker as StickerIcon,
  Plus,
  MinusCircle,
} from "@/components/icons"
import { changeFavorite } from "./sticker-actions"
import { StickerUploadDialog } from "./sticker-upload-dialog"
import {
  ExpressionPicker,
  type ExpressionItem,
} from "@/components/expression-picker"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useSdk } from "@/sdk/context"
import { StickerCell } from "./sticker-cell"
import { useStickerHover } from "./use-sticker-hover"
import { sdkError } from "@/sdk/errors"
import type { ClientMessage } from "@/lib/client-data-api"

export type SendSticker = (id: string) => Promise<ClientMessage | null>

type PickerProps = {
  children: ReactElement
  onSelect: (item: ExpressionItem) => void
  onSendSticker?: SendSticker
  disabled: boolean
}

// 覆盖 TabsContent 默认的 flex-1，避免加载列表时面板高度变化、标签在鼠标松开前移位。
const panelSize =
  "h-[min(21rem,calc(var(--radix-popover-content-available-height)-3rem))] flex-none"
const viewportClassName = "overscroll-contain [&>div]:block!"

export function StickerPicker({ children, ...props }: PickerProps) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const client = useSdk()?.client
  const [upload, setUpload] = useState<{ file: File; owner: Client }>()
  const fileInput = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        hidden
        type="file"
        ref={fileInput}
        accept="image/jpeg,image/png,image/webp"
        aria-label="选择表情图片"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (client && file) {
            close()
            setUpload({ file, owner: client })
          }
        }}
      />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{children}</PopoverTrigger>
        <PopoverContent
          aria-label="选择表情"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          // Portal 内的点击不能冒泡到输入栏，否则点到网格空白处会让输入框抢回焦点。
          onClick={(event) => event.stopPropagation()}
          className="w-[22rem] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl p-0 shadow-lg"
        >
          {open && (
            <PickerContent
              {...props}
              client={client}
              onClose={close}
              onUpload={() => fileInput.current?.click()}
            />
          )}
        </PopoverContent>
      </Popover>
      {upload && upload.owner === client && (
        <StickerUploadDialog
          source={upload.file}
          client={client}
          onClose={() => setUpload(undefined)}
        />
      )}
    </>
  )
}

function PickerContent({
  client,
  onSelect,
  onSendSticker,
  disabled,
  onClose,
  onUpload,
}: Omit<PickerProps, "children"> & {
  client?: Client
  onClose: () => void
  onUpload: () => void
}) {
  const [tab, setTab] = useState("emoji")
  const [started, setStarted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [remove, setRemove] = useState<Sticker>()
  const [removing, setRemoving] = useState(false)
  const [snapshot, setSnapshot] = useState<{
    owner: Client
    list: StickerList
  }>()
  const loading = useRef(false)
  const hover = useStickerHover()
  const list = snapshot?.owner === client ? snapshot?.list : undefined
  const enabled = !!client?.stickers && !!onSendSticker
  useEffect(() => {
    if (!started || !client) return
    return client.stickers.watch(
      (value) => setSnapshot({ owner: client, list: value }),
      (e) => setError(sdkError(e))
    )
  }, [client, started])

  async function refresh() {
    if (!client || loading.current) return
    loading.current = true
    setError("")
    setBusy(true)
    try {
      await client.stickers.refresh()
    } catch (e) {
      setError(sdkError(e))
    } finally {
      setBusy(false)
      loading.current = false
    }
  }
  const send = useCallback(
    async (id: string) => {
      if (!onSendSticker || disabled) return
      onClose()
      await onSendSticker(id)
    },
    [disabled, onClose, onSendSticker]
  )
  function changeTab(value: string) {
    hover(null)
    setRemove(undefined)
    setTab(value)
    if (value !== "emoji" && !started) {
      setStarted(true)
      void refresh()
    }
  }
  return (
    <Tabs value={tab} onValueChange={changeTab} className="gap-0">
      {enabled && (
        <header className="flex h-11 shrink-0 items-center border-b px-2">
          <TabsList aria-label="表情分类" className="gap-1 bg-transparent p-0">
            {(
              [
                ["emoji", "静态表情", Smile],
                ["builtin", "动图表情", StickerIcon],
                ["personal", "我的收藏", Heart],
              ] as const
            ).map(([value, label, Icon]) => (
              <TabsTrigger
                key={value}
                value={value}
                aria-label={label}
                className="size-8 flex-none border-0 p-0 aria-selected:bg-accent aria-selected:text-accent-foreground aria-selected:shadow-none"
              >
                <Icon aria-hidden="true" className="size-5" />
              </TabsTrigger>
            ))}
          </TabsList>
        </header>
      )}
      <TabsContent value="emoji" className={panelSize}>
        <ScrollArea
          className="h-full"
          viewportProps={{ className: viewportClassName }}
        >
          <div className="p-3 [&>div]:max-w-full">
            <ExpressionPicker
              onSelect={(item) => {
                onSelect(item)
                onClose()
              }}
            />
          </div>
        </ScrollArea>
      </TabsContent>
      {(["builtin", "personal"] as const).map((kind) => {
        const items = kind === "builtin" ? list?.builtinItems : list?.items
        return (
          <TabsContent
            key={kind}
            value={kind}
            className={`${panelSize} flex flex-col data-[state=inactive]:hidden`}
          >
            {error && (
              <div
                role="status"
                className="px-4 pt-2 text-xs text-muted-foreground"
              >
                {error}
                {list?.initialized ? "，已显示本地列表" : ""}
              </div>
            )}
            {items?.length || kind === "personal" ? (
              <TooltipProvider
                delayDuration={350}
                skipDelayDuration={0}
                disableHoverableContent
              >
                <ScrollArea
                  className="min-h-0 flex-1"
                  viewportProps={{
                    className: viewportClassName,
                    onScroll: () => hover(null),
                  }}
                >
                  <div className="grid grid-cols-6 gap-1 p-2">
                    {kind === "personal" && (
                      <button
                        type="button"
                        aria-label="添加表情"
                        className="flex aspect-square w-full min-w-0 items-center justify-center rounded-lg bg-muted/50 text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={onUpload}
                      >
                        <Plus aria-hidden="true" className="size-6" />
                      </button>
                    )}
                    {items?.map((item) => (
                      <div className="group/cell relative grid" key={item.id}>
                        {!item.thumbnailUrl && busy ? (
                          <span className="aspect-square" />
                        ) : (
                          <StickerCell
                            key={item.thumbnailUrl ?? item.url}
                            item={item}
                            showNameTooltip={kind === "personal"}
                            onHover={hover}
                            disabled={disabled || !!remove}
                            onSend={send}
                          />
                        )}
                        {kind === "personal" && (
                          <button
                            type="button"
                            title="移除收藏"
                            aria-label={"移除收藏：" + item.name}
                            disabled={removing}
                            className="absolute top-0 right-0 rounded-full bg-popover p-1 text-muted-foreground shadow-sm group-focus-within/cell:opacity-100 group-hover/cell:opacity-100 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:opacity-0"
                            onClick={() => setRemove(item)}
                          >
                            <MinusCircle className="size-4" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </TooltipProvider>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-sm text-muted-foreground">
                {busy ? (
                  <>
                    <LoaderCircle className="size-5 animate-spin" />
                    正在加载表情
                  </>
                ) : (
                  <>
                    <StickerIcon className="size-8 opacity-50" />
                    {list?.initialized ? "暂无动图表情" : "尚未获取表情列表"}
                  </>
                )}
              </div>
            )}
            {kind === "personal" && client && remove && (
              <div
                className="flex items-center gap-2 border-t p-2"
                role="group"
                aria-label="确认移除表情"
              >
                <span className="min-w-0 flex-1 truncate text-xs">
                  移除「{remove.name}」？
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={removing}
                  onClick={() => setRemove(undefined)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={removing}
                  onClick={async () => {
                    setRemoving(true)
                    try {
                      await changeFavorite(client, remove.id, false)
                    } finally {
                      setRemoving(false)
                      setRemove(undefined)
                    }
                  }}
                >
                  移除
                </Button>
              </div>
            )}
          </TabsContent>
        )
      })}
    </Tabs>
  )
}
