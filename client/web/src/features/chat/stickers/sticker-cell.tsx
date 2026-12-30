import { memo, useEffect, useRef, useState } from "react"
import { ContextMenu } from "radix-ui"
import { RotateCw, Trash } from "@/components/icons"
import type { Sticker } from "@sdk"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useStickerImage } from "@/sdk/use-sticker-image"
import type { PlaySticker } from "./use-sticker-hover"

// 旧服务器、尚未回填或离线借用缓存原图时，只绘制默认帧，不常驻隐藏的动画元素。
function LegacyPoster({ uri, onError }: { uri: string; onError: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const image = new Image()
    image.onload = () => {
      const node = canvas.current
      const ctx = node?.getContext("2d")
      if (!node || !ctx) return
      const scale = Math.min(
        1,
        128 / Math.max(image.naturalWidth, image.naturalHeight)
      )
      node.width = Math.max(1, Math.round(image.naturalWidth * scale))
      node.height = Math.max(1, Math.round(image.naturalHeight * scale))
      ctx.drawImage(image, 0, 0, node.width, node.height)
      image.removeAttribute("src")
    }
    image.onerror = onError
    image.src = uri
    return () => {
      image.onload = image.onerror = null
      image.removeAttribute("src")
    }
  }, [uri, onError])
  return <canvas ref={canvas} className="size-full object-contain" />
}

function Original({ id }: { id: string }) {
  const { target, uri, onError } = useStickerImage(id)
  const [loaded, setLoaded] = useState<string>()
  // 原图确实可显示后才隐藏底图，透明区域不能透出旧帧。
  return (
    <span
      ref={target}
      aria-hidden="true"
      data-playing={!!uri && loaded === uri}
      className="peer pointer-events-none absolute inset-0 opacity-0 data-[playing=true]:opacity-100"
    >
      {uri && (
        <img
          src={uri}
          alt=""
          draggable={false}
          className="size-full object-contain"
          onLoad={() => setLoaded(uri)}
          onError={onError}
        />
      )}
    </span>
  )
}

export const StickerCell = memo(function StickerCell({
  item,
  onRequestRemove,
  disabled,
  onHover,
  onSend,
}: {
  item: Sticker
  onRequestRemove?: (item: Sticker) => void
  disabled: boolean
  onHover: (next: PlaySticker | null) => void
  onSend: (id: string) => Promise<void>
}) {
  const [playing, setPlaying] = useState(false)
  const openingConfirm = useRef(false)
  const { target, uri, failed, retry, onError, originalFallback } =
    useStickerImage(item.id, "thumbnail")
  const canPlay = item.thumbnailUrl !== item.url
  const button = (
    <button
      type="button"
      className="relative aspect-square min-w-0 rounded-lg p-1.5 transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      disabled={disabled || (!uri && !failed)}
      aria-label={failed ? "重新加载：" + item.name : "发送表情：" + item.name}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch" && canPlay && !disabled)
          onHover(setPlaying)
      }}
      onPointerLeave={() => onHover(null)}
      onPointerCancel={() => onHover(null)}
      onClick={() => (failed ? retry() : void onSend(item.id))}
    >
      <span
        ref={target}
        className="relative flex size-full items-center justify-center"
      >
        {playing && !disabled && canPlay && uri && <Original id={item.id} />}
        {uri ? (
          <span className="size-full peer-data-[playing=true]:invisible">
            {item.thumbnailUrl && !originalFallback ? (
              <img
                src={uri}
                alt={item.name}
                draggable={false}
                className="size-full object-contain"
                onError={onError}
              />
            ) : (
              <LegacyPoster uri={uri} onError={onError} />
            )}
          </span>
        ) : failed ? (
          <RotateCw className="size-4 text-muted-foreground" />
        ) : (
          <span className="size-4/5 rounded-lg bg-muted/60 motion-safe:animate-pulse" />
        )}
      </span>
    </button>
  )
  if (!onRequestRemove) return button
  return (
    <ContextMenu.Root
      onOpenChange={(open) => {
        if (open) onHover(null)
      }}
    >
      <ContextMenu.Trigger className="grid min-w-0">
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent
            side="top"
            sideOffset={6}
            className="pointer-events-none wrap-anywhere"
          >
            {item.name}
          </TooltipContent>
        </Tooltip>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className="z-50 min-w-28 rounded-md bg-popover p-1 shadow-lg ring-1 ring-foreground/10"
          onCloseAutoFocus={(event) => {
            // 删除确认框已接管焦点，菜单不能再把焦点还给之前的分类标签。
            if (openingConfirm.current) event.preventDefault()
            openingConfirm.current = false
          }}
        >
          <ContextMenu.Item
            className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-destructive outline-hidden select-none focus:bg-destructive/10"
            onSelect={() => {
              openingConfirm.current = true
              onRequestRemove(item)
            }}
          >
            <Trash className="size-4" />
            删除
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
})
