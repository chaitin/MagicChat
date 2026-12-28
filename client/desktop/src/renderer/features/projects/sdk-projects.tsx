import { useEffect, useRef, useState } from "react"
import { Briefcase01Icon, UserIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import type { OfficeBridge } from "../../../shared/sdk-office"
import type { DesktopContactGroup, DesktopProjectSummary } from "../../../shared/account-data"
import { unwrap } from "../contacts/sdk-directory"

type Props = { api: OfficeBridge; targetId: string; theme: "dark" | "light" }
export function ProjectCover({
  api,
  targetId,
  project,
  personal,
}: Pick<Props, "api" | "targetId"> & { project: DesktopProjectSummary; personal: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  const key = project.coverKey
  useEffect(() => {
    if (!key || !ref.current) {
      setSrc(null)
      return
    }
    let live = true
    let pending: Parameters<OfficeBridge["projectCover"]>[0] | undefined
    function cancel() {
      if (pending) void api.cancelCover(pending).catch(() => {})
      pending = undefined
    }
    const observer = new IntersectionObserver(([row]) => {
      if (!live) return
      if (!row.isIntersecting) {
        cancel()
        setSrc(null)
        return
      }
      const input = { targetId, key, requestId: crypto.randomUUID() }
      pending = input
      void unwrap(api.projectCover(input))
        .catch(() => null)
        .then((value) => {
          if (!live || pending !== input) return
          pending = undefined
          setSrc(value)
        })
    })
    observer.observe(ref.current)
    return () => {
      live = false
      observer.disconnect()
      cancel()
    }
  }, [api, targetId, key])
  return (
    <span
      ref={ref}
      className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-xgui-orange text-white"
      aria-hidden
    >
      {key && src ? (
        <img
          className="size-full object-cover"
          draggable={false}
          alt=""
          src={src}
          onError={() => setSrc(null)}
        />
      ) : (
        <HugeiconsIcon
          icon={personal ? UserIcon : Briefcase01Icon}
          size={40 * (26 / 44)}
          strokeWidth={2}
          className="text-white!"
          aria-hidden
        />
      )}
    </span>
  )
}

export function ProjectBindings({
  api,
  targetId,
  projectId,
  close,
}: Pick<Props, "api" | "targetId"> & { projectId: string; close: () => void }) {
  const [groups, setGroups] = useState<DesktopContactGroup[]>([])
  const [groupId, chooseGroup] = useState("")
  const [linked, setLinked] = useState<string[]>()
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const { showToast } = useAnimatedToast()
  useEffect(() => {
    let live = true
    void unwrap(api.directory({ targetId, refresh: true }))
      .then((result) => {
        if (live) setGroups(result.groups.filter((g) => g.joined))
      })
      .catch(() => {
        if (live) setError("群目录未加载")
      })
    return () => {
      live = false
    }
  }, [api, targetId])
  useEffect(() => {
    if (!groupId) return
    let live = true
    setError("")
    setLinked(undefined)
    void unwrap(api.linked({ targetId, groupId }))
      .then((rows) => {
        if (live) setLinked(rows.map((r) => r.id))
      })
      .catch(() => {
        if (live) setError("无法读取群关联，请检查群管理权限。")
      })
    return () => {
      live = false
    }
  }, [api, targetId, groupId, revision])
  const bound = linked?.includes(projectId)
  async function change() {
    if (!groupId || !linked || busy) return
    setBusy(true)
    try {
      await unwrap(api.bind({ targetId, groupId, projectId, bind: !bound }))
      showToast({ status: "success", title: bound ? "已解除关联" : "已关联群聊" })
      setLinked(undefined)
      refresh((n) => n + 1)
    } catch (e) {
      setLinked(undefined)
      setError(e instanceof Error ? e.message : "操作未确认，请刷新核对")
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>管理关联群聊</DialogTitle>
        <label htmlFor="bind-group">群聊关联</label>
        <select
          id="bind-group"
          value={groupId}
          disabled={busy}
          className="rounded border bg-background p-2"
          onChange={(e) => {
            chooseGroup(e.target.value)
            setLinked(undefined)
          }}
        >
          <option value="">选择可管理的群聊</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {groupId && linked && (
          <Button disabled={busy} onClick={() => void change()}>
            {bound ? "解除关联" : "关联群聊"}
          </Button>
        )}
        {groupId && error && (
          <Button variant="outline" onClick={() => refresh((n) => n + 1)}>
            刷新关联
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}
