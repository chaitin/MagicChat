import { useEffect, useState, useRef, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Heart, Plus, RotateCw, Smile, Sticker } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import type { ChatTarget, DraftProjection } from "../../../shared/sdk-compose"
import type { ReadRoom, ReadScope } from "../../../shared/sdk-chat"
import type { HistoryKind, HistoryPage, StickerItem } from "../../../shared/sdk-tools"
import { unwrap } from "../contacts/sdk-directory"
import { fileSize } from "./sdk-attachment"

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "操作未完成，请核对记录"
}
export function SessionTools({ scope, reload }: { scope: ReadScope; reload: () => void }) {
  const api = window.desktop!.chatTools!
  const [open, set] = useState(false),
    [text, status] = useState("")
  const [hidden, rows] = useState<{ id: string; title: string }[]>([])
  const [busy, lock] = useState(false)
  useEffect(() => {
    if (!open) return
    let live = true
    rows([])
    status("正在读取…")
    void Promise.all([unwrap(api.hidden(scope)), unwrap(api.usage(scope))])
      .then(([list, usage]) => {
        if (!live) return
        rows(list)
        status(
          "历史记录约 " +
            fileSize(usage.history) +
            " · 附件 " +
            fileSize(usage.attachments) +
            " · 头像 " +
            fileSize(usage.avatars) +
            " · 表情 " +
            fileSize(usage.stickers),
        )
      })
      .catch((e) => {
        if (live) status(errorText(e))
      })
    return () => {
      live = false
    }
  }, [scope, open, api])
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => set(true)}>
        会话管理
      </Button>
      <Dialog open={open} onOpenChange={set}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>会话管理</DialogTitle>
            <DialogDescription>{text}</DialogDescription>
          </DialogHeader>
          <h3>已隐藏的会话</h3>
          <div className="grid max-h-64 gap-2 overflow-auto text-sm">
            {!hidden.length && "暂无隐藏会话"}
            {hidden.map((r) => (
              <div key={r.id} className="flex items-center justify-between">
                {r.title}
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    lock(true)
                    void unwrap(api.manage({ ...scope, conversationId: r.id, action: "restore" }))
                      .then(() => {
                        set(false)
                        reload()
                      })
                      .catch((e) => status(errorText(e)))
                      .finally(() => lock(false))
                  }}
                >
                  恢复会话
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
export function HistoryTools({
  target,
  room,
  locate,
  go,
}: {
  target: ChatTarget
  room: ReadRoom
  locate: (id: string) => void
  go: (id: string) => void
}) {
  const [open, set] = useState(false),
    [kind, change] = useState<HistoryKind>("files")
  const [cursors, page] = useState<string[]>([]),
    [data, show] = useState<HistoryPage>(),
    [error, report] = useState("")
  const cursor = cursors.at(-1),
    api = window.desktop!.chatTools!
  useEffect(() => {
    let live = true
    show(undefined)
    report("")
    if (!open) return
    void unwrap(api.history({ ...target, kind, cursor }))
      .then((result) => {
        if (live) show(result)
      })
      .catch((e) => {
        if (live) report(errorText(e))
      })
    return () => {
      live = false
    }
  }, [api, target, kind, open, cursor])
  const titles = { files: "会话文件", topics: "话题列表" }
  return (
    <>
      <Button className="ml-auto" size="sm" variant="outline" onClick={() => set(true)}>
        查找记录
      </Button>
      <Dialog open={open} onOpenChange={set}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{kind === "topics" ? "历史话题" : "历史附件"}</DialogTitle>
            <DialogDescription>按需加载，选择记录定位到原消息。</DialogDescription>
          </DialogHeader>
          {room.kind !== "topic" && (
            <div className="flex gap-1">
              {(Object.keys(titles) as HistoryKind[]).map((k) => (
                <Button
                  key={k}
                  variant={k === kind ? "secondary" : "ghost"}
                  onClick={() => {
                    page([])
                    change(k)
                  }}
                >
                  {titles[k]}
                </Button>
              ))}
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="grid max-h-72 gap-1 overflow-auto text-sm">
            {data && !data.items.length && "暂无记录"}
            {data?.items.map((item) => (
              <button
                type="button"
                key={item.id}
                className="grid gap-1 rounded p-2 text-left hover:bg-muted disabled:opacity-60"
                disabled={item.archived}
                onClick={() => {
                  if (kind !== "topics") {
                    set(false)
                    locate(item.id)
                    return
                  }
                  void unwrap(api.selectTopic({ ...target, id: item.id }))
                    .then((id) => {
                      set(false)
                      go(id)
                    })
                    .catch((e) => report(errorText(e)))
                }}
              >
                <span className="truncate">
                  {item.title}
                  {item.archived ? "（已归档）" : ""}
                </span>
                <span className="text-xs text-muted-foreground">{item.extra}</span>
              </button>
            ))}
          </div>
          <div className="flex justify-between">
            {cursor && (
              <Button variant="outline" onClick={() => page(cursors.slice(0, -1))}>
                上一页
              </Button>
            )}
            {data?.nextCursor && (
              <Button variant="outline" onClick={() => page([...cursors, data.nextCursor!])}>
                下一页
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
export function ReactionPeople({
  target,
  id,
  text,
}: {
  target: ChatTarget
  id: string
  text: string
}) {
  const [names, set] = useState<string[]>()
  const { showToast } = useAnimatedToast()
  return (
    <>
      <button
        type="button"
        className="text-xs text-muted-foreground hover:underline"
        aria-label={"查看回应人员 " + text}
        onClick={() =>
          void unwrap(window.desktop!.chatTools!.reactionUsers({ ...target, messageId: id, text }))
            .then((users) => set(users.map((user) => user.name)))
            .catch((e) => showToast({ status: "error", title: errorText(e) }))
        }
      >
        名单
      </button>
      <Dialog
        open={!!names}
        onOpenChange={(open) => {
          if (!open) set(undefined)
        }}
      >
        <DialogContent>
          <DialogTitle>{text} · 回应人员</DialogTitle>
          <DialogDescription className="max-h-72 overflow-auto">
            {names?.join("、") || "暂无回应"}
          </DialogDescription>
        </DialogContent>
      </Dialog>
    </>
  )
}
export function StickerImage({
  id,
  target,
  thumbnail = false,
  children,
}: {
  id: string
  target: ChatTarget
  thumbnail?: boolean
  children?: ReactNode
}) {
  const [src, setSrc] = useState<string>()
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading")
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    setSrc(undefined)
    setStatus("loading")
    void unwrap(window.desktop!.chatTools!.stickerImage({ ...target, id, thumbnail }))
      .then((url) => {
        if (live) setSrc(url)
      })
      .catch(() => {
        if (live) setStatus("failed")
      })
    return () => {
      live = false
    }
  }, [target, id, thumbnail, attempt])
  const image = src && status !== "failed" && (
    <img
      alt="表情"
      draggable={false}
      hidden={status === "loading"}
      className={thumbnail ? "size-full object-contain" : "size-32 object-contain"}
      src={src}
      onLoad={() => setStatus("ready")}
      onError={() => setStatus("failed")}
    />
  )
  // 拿到地址后仍需等待图片加载完成，悬浮原图就绪前保留底下的缩略图。
  if (children != null)
    return (
      <>
        {image}
        {status !== "ready" && children}
      </>
    )
  return (
    <span className="relative block size-32">
      {image}
      {status === "loading" && (
        <span className="absolute inset-0 grid place-items-center rounded-xl border bg-muted/50 text-muted-foreground">
          <Spinner className="size-6" aria-label="表情加载中" />
        </span>
      )}
      {status === "failed" && (
        <button
          type="button"
          aria-label="重新加载表情"
          title="重新加载表情"
          className="grid size-full place-items-center rounded-xl border bg-muted/50 text-muted-foreground hover:bg-muted"
          onClick={() => retry((value) => value + 1)}
        >
          <RotateCw className="size-5" aria-hidden />
        </button>
      )}
    </span>
  )
}
function StickerCell({
  item,
  target,
  disabled,
  onSend,
  onFavorite,
}: {
  item: StickerItem
  target: ChatTarget
  disabled: boolean
  onSend: () => void
  onFavorite: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [visible, show] = useState(false)
  const [hover, play] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      show(entry.isIntersecting)
      if (!entry.isIntersecting) play(false)
    })
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const placeholder = <span aria-hidden className="absolute inset-1 rounded-md bg-foreground/10" />
  return (
    <ContextMenu modal={false} onOpenChange={() => play(false)}>
      <ContextMenuTrigger asChild>
        <button
          ref={ref}
          type="button"
          title={item.name}
          aria-label={"发送表情 " + item.name}
          className="relative grid aspect-square min-w-0 place-items-center rounded-lg p-1 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          disabled={disabled}
          onClick={onSend}
          onPointerEnter={() => play(true)}
          onPointerLeave={() => play(false)}
        >
          {visible ? (
            <StickerImage id={item.id} target={target} thumbnail>
              {placeholder}
            </StickerImage>
          ) : (
            placeholder
          )}
          {visible && hover && (
            <span className="pointer-events-none absolute inset-1 grid place-items-center [&_img]:size-full [&_img]:bg-muted">
              <StickerImage id={item.id} target={target}>
                <span />
              </StickerImage>
            </span>
          )}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={disabled} onSelect={onFavorite}>
          {item.personal ? "移出我的收藏" : "添加到我的收藏"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function StickerPicker({
  target,
  draft,
  onClose,
  onUpload,
  onAccepted,
  children,
}: {
  target: ChatTarget
  draft: DraftProjection
  onClose: () => void
  onUpload: (file: File) => void
  onAccepted: () => void
  children: ReactNode
}) {
  const api = window.desktop!.chatTools!
  const [tab, setTab] = useState("emoji")
  const [items, setItems] = useState<StickerItem[]>()
  const [remove, setRemove] = useState<StickerItem>()
  const [error, report] = useState("")
  const [busy, lock] = useState(false)
  const flight = useRef(false)
  const upload = useRef<HTMLInputElement>(null)
  const { showToast } = useAnimatedToast()
  const disabled = busy || draft.loading || draft.submitting || !!draft.review
  async function perform(fn: () => Promise<void>) {
    if (flight.current) return
    flight.current = true
    lock(true)
    report("")
    try {
      await fn()
    } catch (e) {
      report(errorText(e))
    } finally {
      flight.current = false
      lock(false)
    }
  }
  async function refresh() {
    try {
      setItems(await unwrap(api.stickerList({ ...target, refresh: true })))
    } catch (e) {
      if (!items) setItems(await unwrap(api.stickerList({ ...target, refresh: false })))
      report("暂时无法刷新，已显示本地表情")
    }
  }
  async function update(input: Parameters<typeof api.stickerEdit>[0]) {
    const saved = await unwrap(api.stickerEdit(input))
    try {
      setItems(await unwrap(api.stickerList({ ...target, refresh: saved.syncPending })))
    } catch {
      report("已保存，请重新打开我的收藏核对")
    }
  }
  async function send(id: string) {
    onClose()
    try {
      await unwrap(api.sendSticker({ ...target, id, snapshotId: draft.snapshotId }))
      onAccepted()
    } catch (e) {
      showToast({ status: "error", title: errorText(e) })
    }
  }
  // 静态表情 8 行、7 个行间距和上下内边距。各分类等高，切换时不移动标签。
  const panelSize =
    "h-[min(16.375rem,calc(var(--radix-popover-content-available-height)-2.75rem))] flex-none"
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        setTab(value)
        if (value !== "emoji" && !items) void perform(refresh)
      }}
      className="gap-0"
    >
      <div className="flex h-11 shrink-0 items-center border-b px-2">
        <TabsList aria-label="表情分类" className="gap-1 bg-transparent p-0">
          {(
            [
              ["emoji", "静态表情", Smile],
              ["builtin", "动图表情", Sticker],
              ["personal", "我的收藏", Heart],
            ] as const
          ).map(([value, label, Icon]) => (
            <TabsTrigger
              key={value}
              value={value}
              title={label}
              aria-label={label}
              className="size-8 flex-none p-0 data-[state=active]:bg-accent data-[state=active]:text-xgui-brand data-[state=active]:shadow-none!"
            >
              <Icon className="size-5" aria-hidden />
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent value="emoji" className={panelSize}>
        <ScrollArea className="h-full" viewportClassName="overscroll-contain [&>div]:block!">
          <div className="p-3">{children}</div>
        </ScrollArea>
      </TabsContent>
      {(["builtin", "personal"] as const).map((kind) => {
        const rows = items?.filter((item) => item[kind])
        return (
          <TabsContent key={kind} value={kind} className={panelSize}>
            <ScrollArea className="h-full" viewportClassName="overscroll-contain [&>div]:block!">
              {error && (
                <p role="status" className="px-3 pt-2 text-xs text-muted-foreground">
                  {error}
                </p>
              )}
              {busy && !items ? (
                <p className="py-10 text-center text-sm text-muted-foreground">正在加载表情…</p>
              ) : kind === "builtin" && !rows?.length ? (
                <p className="py-10 text-center text-sm text-muted-foreground">暂无动图表情</p>
              ) : (
                <div className="grid grid-cols-6 gap-1 p-2">
                  {kind === "personal" && (
                    <>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label="添加表情"
                        title="添加表情"
                        className="grid aspect-square place-items-center rounded-lg bg-muted/50 hover:bg-muted"
                        onClick={() => upload.current?.click()}
                      >
                        <Plus className="size-5" aria-hidden />
                      </button>
                      <input
                        hidden
                        ref={upload}
                        type="file"
                        aria-label="选择表情图片"
                        onChange={(event) => {
                          const file = event.target.files?.[0]
                          event.target.value = ""
                          if (file) {
                            onClose()
                            onUpload(file)
                          }
                        }}
                      />
                    </>
                  )}
                  {rows?.map((item) => (
                    <StickerCell
                      key={item.id}
                      target={target}
                      item={item}
                      disabled={disabled}
                      onSend={() => void perform(() => send(item.id))}
                      onFavorite={() => {
                        if (item.personal) setRemove(item)
                        else void perform(() => update({ ...target, id: item.id, action: "add" }))
                      }}
                    />
                  ))}
                </div>
              )}
            </ScrollArea>
          </TabsContent>
        )
      })}
      <AlertDialog
        open={!!remove}
        onOpenChange={(open) => {
          if (!open) setRemove(undefined)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>删除收藏表情？</AlertDialogTitle>
            <AlertDialogDescription>
              将从「我的收藏」中移除「{remove?.name}」，不影响已发送的消息。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (remove)
                  void perform(() => update({ ...target, id: remove.id, action: "remove" }))
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  )
}
