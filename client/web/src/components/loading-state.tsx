import { Spinner } from "@/components/ui/spinner"
import { useRef } from "react"
import { cn } from "@/lib/utils"

export function LoadingState({
  label = "正在加载…",
  className,
  meeting = false,
}: {
  label?: string
  className?: string
  meeting?: boolean
}) {
  const phase = useRef(-(Date.now() % 800))
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground",
        meeting && "text-[13px] leading-[18px]",
        className
      )}
    >
      {meeting ? (
        <span
          aria-hidden="true"
          className="shrink-0 animate-spin rounded-full motion-reduce:animate-none"
          style={{
            width: 22,
            height: 22,
            boxSizing: "border-box",
            border: "2px solid #8884",
            borderTopColor: "#0d9488",
            animationDuration: "800ms",
            animationDelay: `${phase.current}ms`,
          }}
        />
      ) : (
        <Spinner
          aria-hidden="true"
          role="presentation"
          className="size-6 shrink-0 motion-reduce:animate-none"
        />
      )}
      <p style={meeting ? { margin: 0, lineHeight: "18px" } : undefined}>
        {label}
      </p>
    </div>
  )
}
