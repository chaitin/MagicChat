import { Image } from "expo-image"
import { useState } from "react"
import { StyleSheet } from "react-native"
import type { ServerTarget } from "@/core/server-target"
import { resolveServerAssetUrl } from "@/lib/server-asset-url"
import type { RenderAvatar } from "./avatar-source"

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

export function ProjectCover({ server, avatar, render }: {
  server: ServerTarget
  avatar: string
  render: RenderAvatar
}) {
  const source = coverSource(server, avatar)
  const [attempt, setAttempt] = useState(0)
  if (!source || attempt > 1) return render()
  return render(
    <Image
      key={attempt}
      source={source}
      recyclingKey={source.cacheKey}
      cachePolicy={attempt === 0 ? "memory-disk" : "none"}
      contentFit="cover"
      transition={0}
      style={StyleSheet.absoluteFill}
      onError={() => setAttempt(attempt + 1)}
    />
  )
}
