import { useCallback, useEffect, useRef } from "react"
import type { Client } from "@sdk"
import { readTemporaryFileURLs } from "@/lib/client-data-api"
import { useSdk } from "./context"

type Lease = Awaited<ReturnType<Client["attachments"]["acquire"]>>

export function useAttachmentUrl(fileId: string) {
  const client = useSdk()?.client
  const pending = useRef<Promise<Lease> | null>(null)
  useEffect(
    () => () => {
      const lease = pending.current
      pending.current = null
      // 切换会话时下载可能尚未完成，迟到的租约也要归还。
      void lease?.then((file) => file.release()).catch(() => undefined)
    },
    [client, fileId]
  )

  return useCallback(async () => {
    if (!client) {
      const urls = await readTemporaryFileURLs([fileId])
      const url = (urls.find((item) => item.fileId === fileId) ?? urls[0])?.url
      if (!url) throw new Error("missing read url")
      return url
    }
    const request = (pending.current ??= client.attachments.acquire(fileId))
    try {
      const file = await request
      if (pending.current !== request) throw new Error("cancelled")
      return file.localUri
    } catch (error) {
      if (pending.current === request) pending.current = null
      throw error
    }
  }, [client, fileId])
}
