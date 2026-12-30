import { useEffect, useState } from "react"
import type { IntegrationClient } from "../../../../integrations/typescript/integrations"
import { Button } from "@/components/ui/button"
import { integrationErrorMessage } from "../../../../shared/integration-error"

export function MeetingNotificationSettings({
  sdk,
}: {
  sdk: IntegrationClient
}) {
  const [page, setPage] = useState<{
    sdk: IntegrationClient
    url: string
    external: boolean
  } | null>(null)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    setError("")
    void sdk.meetings
      .open({ path: "/", params: { settings: "1" } })
      .then(({ url }) => {
        const source = new URL(url)
        if (!["http:", "https:"].includes(source.protocol))
          throw new Error("会议服务地址无效")
        const external =
          location.protocol === "https:" && source.protocol === "http:"
        if (!external) {
          source.searchParams.set("inline", "1")
          source.searchParams.set("compact", "1")
        }
        const authenticated = new URL("/auth/launch", source.origin)
        authenticated.searchParams.set(
          "return_to",
          source.pathname + source.search
        )
        if (!cancelled) setPage({ sdk, url: authenticated.href, external })
      })
      .catch((reason) => {
        if (!cancelled)
          setError(integrationErrorMessage(reason, "读取会议通知设置失败"))
      })
    return () => {
      cancelled = true
    }
  }, [sdk, attempt])
  return (
    <section aria-label="会议通知设置" className="space-y-2">
      {error ? (
        <div role="alert" className="text-sm text-destructive">
          {error}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setAttempt((n) => n + 1)}
          >
            重试
          </Button>
        </div>
      ) : page?.sdk === sdk ? (
        page.external ? (
          <div className="space-y-2 text-sm">
            <p role="status" className="text-muted-foreground">
              当前会议服务使用 HTTP，无法嵌入 HTTPS
              页面。可在独立窗口配置会议通知。
            </p>
            <a
              href={page.url}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="underline underline-offset-4"
            >
              独立窗口打开会议设置
            </a>
          </div>
        ) : (
          <iframe
            title="会议通知设置"
            src={page.url}
            className="h-[268px] w-full rounded-md border-0"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
          />
        )
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          正在读取会议通知设置…
        </p>
      )}
    </section>
  )
}
