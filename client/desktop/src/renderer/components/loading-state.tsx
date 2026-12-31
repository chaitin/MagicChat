import type { ReactNode } from "react"

export function LoadingState({
  label = "正在加载…",
  children,
}: {
  label?: string
  children?: ReactNode
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className="size-6 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
      />
      <p>{label}</p>
      {children}
    </div>
  )
}

export function StartupLoading({ label = "正在打开即应…" }: { label?: string }) {
  return (
    <main className="flex h-dvh flex-col bg-background text-foreground">
      <LoadingState label={label} />
    </main>
  )
}
