import { RotateCw } from "@/components/icons"
import { useStickerImage } from "@/sdk/use-sticker-image"

type Props = { stickerId: string; name?: string; disabled?: boolean }

export function StickerImage({ stickerId, name = "表情", disabled }: Props) {
  const { target, uri, failed, retry, onError } = useStickerImage(stickerId)
  return (
    <span
      ref={target}
      className="flex size-30 max-w-full items-center justify-center"
    >
      {uri ? (
        <img
          data-slot="message-sticker"
          src={uri}
          alt={name}
          title={name}
          draggable={false}
          className="size-full object-contain"
          onError={onError}
        />
      ) : failed ? (
        <button
          type="button"
          disabled={disabled}
          className="flex items-center gap-1 rounded-lg bg-muted/60 p-2 text-xs text-muted-foreground hover:bg-muted"
          onClick={retry}
          aria-label="重新加载表情"
        >
          <RotateCw className="size-4" /> 重试
        </button>
      ) : (
        <span
          className="size-4/5 rounded-xl bg-muted/50 motion-safe:animate-pulse"
          aria-label="加载表情"
        />
      )}
    </span>
  )
}
