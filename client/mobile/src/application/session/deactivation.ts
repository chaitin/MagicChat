import type { SDKManager, SDKSession } from "@/adapters/sdk/contracts"
import { sdkWriteNeedsReview } from "../../../../shared/sdk-write"

type Owner = Pick<SDKManager, "current" | "remove" | "close">

export function deactivationActions(owner: Owner, session: SDKSession, signal: AbortSignal) {
  const { account, client } = session
  function current() {
    const now = owner.current()
    return (
      now?.client === client &&
      now.account.key === account.key &&
      now.account.userId === account.userId &&
      now.account.serverId === account.serverId &&
      now.account.serverUrl === account.serverUrl
    )
  }
  function check() {
    if (signal.aborted || !current()) throw Error("account_mismatch")
  }
  async function verify(email: string) {
    check()
    const me = await client.account.getMe()
    check()
    if (!email.trim() || me.id !== account.userId || me.email.trim() !== email.trim())
      throw Error("account_mismatch")
  }
  async function requestCode(email: string) {
    await verify(email)
    check()
    const reply = await client.request<{ expires_in_seconds: number; retry_after_seconds: number }>(
      { method: "POST", path: "/me/deactivation/code" },
      { signal },
    )
    check()
    if (
      !Number.isSafeInteger(reply?.expires_in_seconds) ||
      reply.expires_in_seconds < 1 ||
      !Number.isSafeInteger(reply.retry_after_seconds) ||
      reply.retry_after_seconds < 0
    )
      throw Error("bad_response")
    return reply.retry_after_seconds
  }
  async function submit(email: string, code: string, disableAuto: () => Promise<void>) {
    if (!/^[0-9]{8}$/.test(code)) throw Error("invalid_code")
    await verify(email)
    check()
    await disableAuto()
    check()
    try {
      const response = await client.request<unknown>(
        { method: "POST", path: "/me/deactivation", body: { code } },
        { signal },
      )
      if (
        !response ||
        typeof response !== "object" ||
        Array.isArray(response) ||
        Object.keys(response).length
      )
        throw Error("bad_response")
    } catch (error) {
      const info = error as { code?: string; outcome?: string; recovery?: string }
      const review = sdkWriteNeedsReview(error)
      const legacyRejected =
        info?.code === "invalid_code" ||
        info?.code === "invalid_request" ||
        info?.outcome === "not_started"
      const rejected = review === undefined ? legacyRejected : !review
      if (rejected && info?.recovery !== "reauthenticate") throw error
      // 回执丢失时不重发注销，也不当作注销成功。关闭这一实例后由用户主动复核。
      if (current()) await owner.close()
      throw Error("deactivation_uncertain")
    }
    // 账号已由服务器注销，不能再调 logout，也不能清理随后登录的另一实例。
    if (!current()) return
    try {
      await owner.remove(account.key)
    } catch {
      if (current()) await owner.close()
      throw Error("deactivation_cleanup")
    }
  }
  return { requestCode, submit }
}
