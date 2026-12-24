import type { ServerTarget } from "@/core/server-target"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { assertSafeAuthenticatedTarget, assertSecureTransport } from "@/data/auth/security-boundaries"
import { productSDK } from "./product"

export function sdkAvatarServer(
  account: Pick<SDKSession["account"], "serverId" | "serverUrl" | "userId" | "key">,
) {
  const target = { id: account.serverId, url: account.serverUrl, userId: account.userId }
  assertSafeAuthenticatedTarget(target)
  assertSecureTransport(target.url)
  // 旧公共头像缓存只接受服务器键。原生账号键已绑定服务器 ID、规范化 URL 和用户 ID。
  return { id: "sdk-avatar:" + account.key, url: target.url }
}

export function sdkServerTarget(server: ServerTarget) {
  return accountTarget(server, productSDK)
}

// 编辑旧版 HTTP 地址时不能先要求地址已经可登录；有本地账号的服务器仍须锁定。
export function sdkServerId(id: string, product: boolean = productSDK) {
  if (!id.trim() || id.startsWith("sdk-debug:")) throw Error("invalid_server")
  return product ? id : "sdk-debug:" + id
}

export function accountTarget(server: ServerTarget, product: boolean) {
  const url = new URL(server.url)
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error("invalid_server")
  return {
    serverId: sdkServerId(server.id, product),
    serverUrl: url.href.replace(/[/]+$/, ""),
  }
}

export function savedForTarget<T extends { serverId: string; serverUrl: string }>(
  rows: T[],
  target: { serverId: string; serverUrl: string },
) {
  return rows.filter((row) => row.serverId === target.serverId && row.serverUrl === target.serverUrl)
}
