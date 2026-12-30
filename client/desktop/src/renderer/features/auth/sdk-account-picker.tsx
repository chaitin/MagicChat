import { useEffect, useRef, useState } from "react"
import type { AccountBridge, AccountSummary, Connection } from "../../../shared/auth"
import { Button } from "@/components/ui/button"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"

export function SdkAccountPicker({
  bridge,
  current,
  onSelected,
}: {
  bridge: AccountBridge
  current?: Connection
  onSelected: (connection: Connection) => void
}) {
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [busy, setBusy] = useState(false)
  const { showToast } = useAnimatedToast()
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    let live = true
    void bridge
      .list()
      .then((result) => {
        if (!live) return
        if (result.ok) setAccounts(result.data.filter((item) => !item.current))
        else showToast({ status: "error", title: result.error.message })
      })
      .catch(() => {
        if (live) showToast({ status: "error", title: "无法读取已保存的账号" })
      })
    return () => {
      live = false
      active.current = false
    }
  }, [bridge, current?.targetId, showToast])
  async function select(key: string) {
    if (busy) return
    setBusy(true)
    try {
      const result = await bridge.switchTo({ targetId: current?.targetId ?? null, key })
      if (!active.current) return
      if (result.ok) onSelected(result.data)
      else showToast({ status: "error", title: "切换失败", description: result.error.message })
    } catch {
      if (active.current) showToast({ status: "error", title: "账号服务暂不可用" })
    } finally {
      if (active.current) setBusy(false)
    }
  }
  if (!accounts.length) return null
  return (
    <section aria-label="已保存的账号" className="grid max-h-48 gap-2 overflow-y-auto">
      <h2 className="text-sm text-muted-foreground">{current ? "切换账号" : "已保存的账号"}</h2>
      {accounts.map((item) => (
        <Button
          className="justify-between"
          key={item.key}
          variant="outline"
          disabled={busy}
          onClick={() => void select(item.key)}
        >
          <span className="truncate">{item.name}</span>
          <span className="truncate text-muted-foreground">{item.serverName}</span>
        </Button>
      ))}
    </section>
  )
}
