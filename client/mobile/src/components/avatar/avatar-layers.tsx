import { Image } from "expo-image"
import { useState } from "react"
import { StyleSheet } from "react-native"
import type { ServerTarget } from "@/core/server-target"
import { resolveServerAssetUrl } from "@/lib/server-asset-url"

// 协作项目封面是公开资源，不是用户头像，不能借用账号凭据或重建旧附件索引。
function coverSource(server: ServerTarget, avatar: string) {
  try {
    const url = new URL(resolveServerAssetUrl(server.url, avatar))
    if (url.protocol !== "https:" || url.username || url.password) return null
    url.hash = ""
    const uri = url.toString()
    return { uri, cacheKey: JSON.stringify(["project-cover", server.id, server.url, uri]) }
  } catch {
    return null
  }
}

export function ProjectCover({ server, avatar }: { server: ServerTarget; avatar: string }) {
  const source = coverSource(server, avatar)
  const [failedKey, setFailedKey] = useState<string>()
  if (!source) return null
  const retry = failedKey === source.cacheKey
  return (
    <Image
      key={retry ? "retry" : "cached"}
      source={source}
      recyclingKey={source.cacheKey}
      cachePolicy={retry ? "none" : "memory-disk"}
      contentFit="cover"
      transition={0}
      style={StyleSheet.absoluteFill}
      onError={retry ? undefined : () => setFailedKey(source.cacheKey)}
    />
  )
}
