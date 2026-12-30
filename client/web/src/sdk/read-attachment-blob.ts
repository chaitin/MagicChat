import type { Client } from "@sdk"

export async function readAttachmentBlob(
  client: Client,
  fileId: string,
  signal: AbortSignal
) {
  const file = await client.attachments.acquire(fileId, { signal })
  try {
    // 只读取当前账号 SDK 持有的本地副本，不直接请求远程附件。
    if (!file.localUri.startsWith("blob:")) throw Error("invalid_source")
    const response = await fetch(file.localUri, { signal })
    if (!response.ok) throw Error("invalid_source")
    return await response.blob()
  } finally {
    await file.release()
  }
}
