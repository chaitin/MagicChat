import type { ComponentProps } from "react"
import { FileText } from "@/components/icons"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

export function DocumentLoadingState({
  label = "正在打开文档",
  description = "正在连接 MagicDoc，请稍候",
  className,
  ...props
}: ComponentProps<"div"> & { label?: string; description?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-5 p-6 text-center",
        className
      )}
      {...props}
    >
      <div className="relative" aria-hidden="true">
        <div className="flex size-16 items-center justify-center rounded-2xl bg-xgui-brand/10 text-xgui-brand">
          <FileText className="size-8" strokeWidth={1.75} />
        </div>
        <span className="absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full bg-background text-xgui-brand shadow-xs ring-4 ring-background">
          <Spinner
            aria-hidden="true"
            role="presentation"
            className="size-3.5 motion-reduce:animate-none"
          />
        </span>
      </div>
      <div className="max-w-xs min-w-0 space-y-2 break-words">
        <p className="text-base font-medium text-foreground">{label}</p>
        <p className="text-sm/relaxed text-muted-foreground">{description}</p>
      </div>
    </div>
  )
}
