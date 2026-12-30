import type { ActiveAccount } from "@magicchat/client-sdk/desktop"
import { participantKey, participantName } from "../../shared/participant-name.ts"

export type NameSource = Pick<ActiveAccount["client"]["contacts"], "getUsers" | "getApps">
type Participant = { type: "user" | "app"; id: string }

// 仅供主进程使用。输入来自已校验的消息窗口或 SDK 回应名单，不接受渲染端传入的身份。
export async function lookupNames(
  contacts: NameSource,
  missing: Participant[],
  signal: AbortSignal,
) {
  const names = new Map<string, string>()
  async function load(type: Participant["type"]) {
    const ids = [...new Set(missing.filter((p) => p.type === type).map((p) => p.id.toLowerCase()))]
    for (let offset = 0; offset < ids.length && !signal.aborted; offset += 500) {
      const batch = ids.slice(offset, offset + 500)
      const profiles =
        type === "app"
          ? await contacts.getApps(batch, { signal })
          : await contacts.getUsers(batch, { signal })
      if (signal.aborted) return
      profiles.forEach((profile, index) => {
        if (!profile || profile.id.toLowerCase() !== batch[index]) return
        const name = participantName(
          profile.id,
          "nickname" in profile && profile.nickname,
          profile.name,
        )
        if (name) names.set(participantKey(type, profile.id), name)
      })
    }
  }
  // 一类身份离线或不可见时，仍保留另一类的结果。
  await Promise.allSettled([load("user"), load("app")])
  return names
}
