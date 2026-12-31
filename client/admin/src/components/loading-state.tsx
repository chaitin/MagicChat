import type { ComponentProps } from "react"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

export function LoadingState({
  label = "正在加载",
  description,
  variant = "default",
  className,
  ...props
}: ComponentProps<"div"> & {
  label?: string
  description?: string
  variant?: "default" | "compact" | "inline"
}) {
  const inline = variant === "inline"
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(
        "min-w-0 items-center justify-center text-center",
        inline
          ? "inline-flex gap-2 text-sm text-muted-foreground"
          : "flex flex-col gap-4 p-6",
        variant === "default" && "min-h-0 flex-1",
        variant === "compact" && "min-h-36 gap-3",
        className
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex shrink-0 items-center justify-center text-primary",
          !inline && "rounded-2xl bg-primary/10",
          variant === "default" && "size-14",
          variant === "compact" && "size-10 rounded-xl"
        )}
      >
        <Spinner
          aria-hidden="true"
          role="presentation"
          className={cn(
            "motion-reduce:animate-none",
            inline ? "size-4" : variant === "compact" ? "size-5" : "size-6"
          )}
        />
      </span>
      <div className="max-w-xs min-w-0 space-y-1.5 break-words">
        <p
          className={cn(
            !inline && "text-sm",
            variant === "default"
              ? "font-medium text-foreground"
              : "text-muted-foreground"
          )}
        >
          {label}
        </p>
        {description && (
          <p className="text-xs/relaxed text-muted-foreground">{description}</p>
        )}
      </div>
    </div>
  )
}
