import { useEffect, useState } from "react"
import { useSdk } from "@/sdk/context"

// 待发气泡只读取 SDK 暂存件；上传完成时正式气泡会按 fileId 重新取图。
export function PendingImage({
  localId,
  fallback,
}: {
  localId: number
  fallback: string
}) {
  const client = useSdk()?.client
  const [source, setSource] = useState<{
    client: typeof client
    id: number
    uri: string
  }>()
  useEffect(() => {
    if (!client) return
    const cancel = new AbortController()
    const lease = client.attachments.acquire(
      { type: "pending", localId },
      { signal: cancel.signal }
    )
    void lease
      .then((file) => {
        if (!cancel.signal.aborted && file.localUri.startsWith("blob:"))
          setSource({ client, id: localId, uri: file.localUri })
      })
      .catch(() => {})
    return () => {
      cancel.abort()
      void lease.then((file) => file.release()).catch(() => {})
    }
  }, [client, localId])
  if (!source || source.client !== client || source.id !== localId)
    return <span>{fallback}</span>
  return (
    <img
      className="max-h-64 max-w-full rounded-lg object-contain"
      src={source.uri}
      alt={fallback}
    />
  )
}
