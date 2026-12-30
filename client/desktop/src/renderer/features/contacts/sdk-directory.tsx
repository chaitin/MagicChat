import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import type { AuthResult } from "../../../shared/auth"
import type {
  DesktopClientApp,
  DesktopContactDirectory,
  ClientAppVisibility,
} from "../../../shared/account-data"
import type {
  ContactRef,
  GroupView,
  MemberRef,
  OfficeBridge,
  OfficeReceipt,
} from "../../../shared/sdk-office"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { GroupAvatarPicker } from "../chat/components/group-avatar-picker"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import { cn } from "@/lib/utils"

export async function unwrap<T>(promise: Promise<AuthResult<T>>) {
  const reply = await promise.catch(() => {
    throw Error("没有收到回执，请先刷新核对，不要重复提交")
  })
  if (!reply.ok) throw Error(reply.error.message)
  return reply.data
}
const tabs = { user: "联系人", group: "群聊", app: "应用", owned: "我的应用" }
const roles = { owner: "群主", admin: "管理员", member: "成员" }
type Entry = ContactRef & { name: string; hint: string; joined?: boolean }
type Props = {
  initial?: { tab: keyof typeof tabs; id: string }
  api: OfficeBridge
  targetId: string
  me: string
  theme: "dark" | "light"
  go: (id: string) => void
}
function entries(book: DesktopContactDirectory): Entry[] {
  return [
    ...book.users.map((u) => ({
      id: u.id,
      type: "user" as const,
      name: u.nickname || u.name,
      hint: u.nickname ? u.name : "",
    })),
    ...book.groups.map((g) => ({
      id: g.id,
      type: "group" as const,
      name: g.name,
      hint: (g.joined ? "已加入" : "公开群") + " · " + g.memberCount + " 人",
      joined: g.joined,
    })),
    ...book.apps.map((a) => ({
      id: a.id,
      type: "app" as const,
      name: a.name,
      hint: a.description,
    })),
  ]
}
function Members({
  options,
  selected,
  set,
}: {
  options: Entry[]
  selected: MemberRef[]
  set: (rows: MemberRef[]) => void
}) {
  return (
    <div className="grid max-h-48 gap-1 overflow-auto rounded-lg border p-2">
      {options.map((item) => {
        const has = (row: MemberRef) => row.id === item.id && row.type === item.type
        return (
          item.type !== "group" && (
            <label
              className="flex items-center gap-2 rounded px-2 py-1 hover:bg-muted"
              key={item.type + item.id}
            >
              <input
                type="checkbox"
                checked={selected.some(has)}
                onChange={(e) =>
                  set(
                    e.target.checked
                      ? [...selected, { id: item.id, type: item.type as MemberRef["type"] }]
                      : selected.filter((r) => !has(r)),
                  )
                }
              />
              {item.name}
              {item.type === "app" ? "（应用）" : ""}
            </label>
          )
        )
      })}
    </div>
  )
}
function Confirm({ label, disabled, run }: { label: string; disabled: boolean; run: () => void }) {
  const [open, set] = useState(false)
  return (
    <>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => set(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={set}>
        <DialogContent>
          <DialogTitle>确认{label}？</DialogTitle>
          <DialogDescription>此操作会立即生效，请确认所选对象。</DialogDescription>
          <DialogFooter>
            <Button variant="outline" onClick={() => set(false)}>
              取消
            </Button>
            <Button
              disabled={disabled}
              onClick={() => {
                set(false)
                run()
              }}
            >
              确认{label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
function Presence({ online }: { online?: boolean | null }) {
  if (online == null) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground">
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          online ? "bg-emerald-500" : "bg-muted-foreground/50",
        )}
      />
      {online ? "在线" : "离线"}
    </span>
  )
}

// 和原通讯录的虚拟行共用可见范围；仅选中项和可见用户、应用持有状态订阅。
export function useDirectoryPresence(
  targetId: string,
  items: MemberRef[],
  directory: DesktopContactDirectory | null,
) {
  const api = window.desktop?.sdkOffice
  const [states, setStates] = useState(new Map<string, boolean | null>())
  const view = useRef("")
  const watching = useRef(new Set<string>())
  // 选中项也可能在可视列表内。按集合比较，切换资料不重建相同的订阅。
  const keys = [...new Set(items.map((item) => item.type + ":" + item.id))].slice(0, 64).sort()
  const signature = JSON.stringify(keys)
  useLayoutEffect(() => {
    if (!api) return
    const viewId = crypto.randomUUID()
    view.current = viewId
    setStates(new Map())
    const stop = api.onPresence((event) => {
      const key = event.type + ":" + event.id
      if (
        view.current === viewId &&
        event.targetId === targetId &&
        event.viewId === viewId &&
        watching.current.has(key)
      )
        setStates((last) =>
          last.get(key) === event.online ? last : new Map(last).set(key, event.online),
        )
    })
    return () => {
      view.current = ""
      stop()
      void api.setPresence({ targetId, viewId, items: [] }).catch(() => {})
    }
  }, [api, targetId])
  useLayoutEffect(() => {
    if (!api) return
    const keys: string[] = JSON.parse(signature)
    const next = new Set(keys)
    watching.current = next
    setStates((last) => new Map([...last].filter(([key]) => next.has(key))))
    const members = keys.map((key): MemberRef => {
      const [type, id] = key.split(":")
      return { type: type === "app" ? "app" : "user", id }
    })
    void api.setPresence({ targetId, viewId: view.current, items: members }).catch(() => {})
  }, [api, targetId, signature, directory])
  return states
}
export function OfficeDialog({
  kind,
  id,
  close,
  invite,
  ...props
}: Props & { kind: "owned" | "group"; id?: string; close: () => void; invite?: boolean }) {
  const { api, targetId } = props
  const [book, setBook] = useState<DesktopContactDirectory>()
  const [owned, setOwned] = useState<DesktopClientApp>()
  const [error, setError] = useState("")
  useEffect(() => {
    let live = true
    void (async () => {
      const data = await unwrap(api.directory({ targetId, refresh: true }))
      if (!live) return
      if (kind === "owned" && id) {
        const apps = await unwrap(api.owned({ targetId }))
        if (!live) return
        const item = apps.find((a) => a.id === id)
        if (!item) throw Error("应用已不可用")
        setOwned(item)
      }
      setBook(data)
    })().catch((reason) => {
      if (live) setError(reason instanceof Error ? reason.message : "加载失败")
    })
    return () => {
      live = false
    }
  }, [api, targetId, id, kind])
  const all = book ? entries(book) : []
  const item = all.find((e) => e.id === id && e.type === (kind === "group" ? "group" : "app"))
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[80vh] overflow-auto sm:max-w-lg"
      >
        <DialogTitle>
          {kind === "group" ? (invite ? "添加成员" : "会话信息") : id ? "修改资料" : "创建应用"}
        </DialogTitle>
        {error ? (
          <p role="alert">{error}</p>
        ) : !book ? (
          "加载中…"
        ) : id && !item ? (
          "当前对象已不可用"
        ) : (
          <DirectoryDetail
            {...props}
            kind={kind}
            all={all}
            app={owned}
            item={item}
            creating={!id}
            refresh={close}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
function DirectoryDetail({
  online,
  api,
  targetId,
  me,
  theme,
  go,
  item,
  app,
  kind,
  all,
  creating,
  refresh,
}: Props & {
  online?: boolean | null
  kind: keyof typeof tabs
  app?: DesktopClientApp
  item?: Entry
  all: Entry[]
  creating: boolean
  refresh: (id: string) => void
}) {
  const id = item?.id ?? ""
  const [group, setGroup] = useState<GroupView>()
  const [name, setName] = useState(item?.name ?? ""),
    [description, setDescription] = useState(app?.description ?? "")
  const [visibility, setVisibility] = useState<ClientAppVisibility>(app?.visibility ?? "creator")
  const [members, setMembers] = useState<MemberRef[]>(
    app?.userIds.map((id) => ({ id, type: "user" })) ?? [],
  )
  const [adding, setAdding] = useState("")
  const [secret, setSecret] = useState("")
  const [avatar, setAvatar] = useState(false),
    [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("")
  const lock = useRef(false),
    live = useRef(true)
  const { showToast } = useAnimatedToast()
  useEffect(() => {
    live.current = true
    if (kind === "group" && !creating)
      void unwrap(api.group({ targetId, id }))
        .then((data) => {
          if (live.current) {
            setGroup(data)
            setDescription(data.announcement)
            setName(data.name)
          }
        })
        .catch(() => {
          if (live.current) setError("群资料已变化，请刷新目录")
        })
    return () => {
      live.current = false
    }
  }, [api, targetId, id, kind, creating])
  async function perform(job: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      await job()
    } catch (reason) {
      if (live.current) setError(reason instanceof Error ? reason.message : "操作未完成")
    } finally {
      lock.current = false
      if (live.current) setBusy(false)
    }
  }
  const write = (job: () => Promise<AuthResult<OfficeReceipt>>) =>
    perform(async () => {
      const result = await unwrap(job())
      if (!live.current) return
      showToast({
        status: "success",
        title: result.syncPending ? "已受理，等待同步，请勿重复提交" : "已保存",
      })
      refresh(result.id)
    })
  const act = (fields: Parameters<OfficeBridge["editGroup"]>[0]) =>
    void write(() => api.editGroup(fields))
  const manage = group?.role === "owner" || group?.role === "admin"
  const options = all.filter(
    (row) =>
      row.type !== "group" &&
      row.id !== me &&
      !group?.members.some((m) => m.id === row.id && m.type === row.type),
  )
  function credentials(rotate: boolean) {
    void perform(async () => {
      setSecret("")
      const result = await unwrap(api.secret({ targetId, id, rotate }))
      if (live.current) setSecret(result.secret)
    })
  }
  const label = (s: string, children: ReactNode) => (
    <label className="grid gap-1.5 font-medium">
      {s}
      {children}
    </label>
  )
  return (
    <div className="mx-auto grid max-w-2xl gap-4 rounded-xl border bg-card p-5 text-sm">
      <div className="flex items-center gap-3">
        {item && (
          <EntityAvatar
            targetId={targetId}
            type={item.type}
            id={id}
            theme={theme}
            label={item.name}
          />
        )}
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {item?.name || (kind === "group" ? "新建群聊" : "创建应用")}
            <Presence online={online} />
          </h2>
          <p className="text-muted-foreground">{item?.hint}</p>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <fieldset className="grid min-w-0 gap-4" disabled={busy}>
        {item && kind !== "owned" && (kind !== "group" || group?.role) && id !== me && (
          <Button
            onClick={() =>
              void perform(async () => {
                const r = await unwrap(api.open({ targetId, type: item.type, id }))
                if (!live.current) return
                if (r.syncPending) showToast({ status: "success", title: "会话已创建，正在同步" })
                go(r.id)
              })
            }
          >
            打开会话
          </Button>
        )}
        {kind === "group" && creating && (
          <>
            {label("群名称", <Input value={name} onChange={(e) => setName(e.target.value)} />)}
            <Members options={options} selected={members} set={setMembers} />
            <Button
              disabled={!name.trim() || !members.length}
              onClick={() => void write(() => api.createGroup({ targetId, name, members }))}
            >
              创建群聊
            </Button>
          </>
        )}
        {group && !group.role && group.visibility === "public" && (
          <Button onClick={() => act({ targetId, id, action: "join" })}>加入公开群</Button>
        )}
        {group?.role && (
          <>
            <p>
              我的身份：{roles[group.role]} · {group.visibility === "public" ? "公开群" : "私有群"}
            </p>
            {manage ? (
              <>
                {label("群名称", <Input value={name} onChange={(e) => setName(e.target.value)} />)}
                <Button
                  variant="outline"
                  disabled={!name.trim() || name === group.name}
                  onClick={() => act({ targetId, id, action: "rename", value: name })}
                >
                  保存群名称
                </Button>
                {label(
                  "群公告",
                  <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />,
                )}
                <Button
                  variant="outline"
                  disabled={description === group.announcement}
                  onClick={() => act({ targetId, id, action: "announcement", value: description })}
                >
                  发布公告
                </Button>
                <Confirm
                  disabled={busy}
                  label={group.visibility === "public" ? "设为私有群" : "设为公开群"}
                  run={() =>
                    act({
                      targetId,
                      id,
                      action: "visibility",
                      value: group.visibility === "public" ? "private" : "public",
                    })
                  }
                />
                <div className="flex gap-2">
                  <select
                    aria-label="选择新成员"
                    className="min-w-0 flex-1 rounded border bg-background p-2"
                    value={adding}
                    onChange={(e) => setAdding(e.target.value)}
                  >
                    <option value="">选择新成员</option>
                    {options.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <Button
                    disabled={!adding}
                    onClick={() => {
                      const row = options.find((m) => m.id === adding)
                      if (row && row.type !== "group")
                        act({ targetId, id, action: "add", member: { id: adding, type: row.type } })
                    }}
                  >
                    添加成员
                  </Button>
                </div>
              </>
            ) : (
              <p className="whitespace-pre-wrap">{group.announcement || "暂无群公告"}</p>
            )}
            <div className="grid max-h-72 gap-2 overflow-auto">
              {group.members.map((m) => (
                <div key={m.type + m.id} className="flex items-center gap-2">
                  <span className="mr-auto truncate">
                    {m.name} · {roles[m.role]}
                  </span>
                  {manage && m.id !== me && m.role !== "owner" && (
                    <>
                      {group.role === "owner" && (
                        <Confirm
                          label={m.role === "admin" ? "取消管理员" : "设为管理员"}
                          disabled={busy}
                          run={() =>
                            act({
                              targetId,
                              id,
                              action: m.role === "admin" ? "demote" : "promote",
                              member: m,
                            })
                          }
                        />
                      )}
                      {(group.role === "owner" || m.role === "member") && (
                        <Confirm
                          label="移除成员"
                          disabled={busy}
                          run={() => act({ targetId, id, action: "remove", member: m })}
                        />
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
            <Confirm
              label={group.role === "owner" ? "解散群聊" : "退出群聊"}
              disabled={busy}
              run={() =>
                act({ targetId, id, action: group.role === "owner" ? "dissolve" : "leave" })
              }
            />
          </>
        )}
        {kind === "owned" && (
          <>
            {label("应用名称", <Input value={name} onChange={(e) => setName(e.target.value)} />)}
            {label(
              "应用说明",
              <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />,
            )}
            {label(
              "可见范围",
              <select
                className="rounded border bg-background p-2"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as ClientAppVisibility)}
              >
                <option value="creator">仅自己</option>
                <option value="public">公开</option>
                <option value="restricted">指定成员</option>
              </select>,
            )}
            {visibility === "restricted" && (
              <Members
                options={options.filter((r) => r.type === "user")}
                selected={members}
                set={setMembers}
              />
            )}
            <Button
              disabled={!name.trim()}
              onClick={() =>
                void write(() =>
                  api.editApp({
                    targetId,
                    id,
                    action: creating ? "create" : "update",
                    values: { name, description, visibility, userIds: members.map((m) => m.id) },
                  }),
                )
              }
            >
              {creating ? "确认创建应用" : "保存应用"}
            </Button>
            {app && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => credentials(false)}>
                  查看连接密钥
                </Button>
                <Confirm label="轮换密钥" disabled={busy} run={() => credentials(true)} />
                <Confirm
                  label={app.enabled ? "停用应用" : "启用应用"}
                  disabled={busy}
                  run={() =>
                    void write(() =>
                      api.editApp({ targetId, id, action: app.enabled ? "disable" : "enable" }),
                    )
                  }
                />
                <Confirm
                  label="删除应用"
                  disabled={busy}
                  run={() => void write(() => api.editApp({ targetId, id, action: "delete" }))}
                />
              </div>
            )}
            <Dialog
              open={!!secret}
              onOpenChange={(open) => {
                if (!open) setSecret("")
              }}
            >
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>应用连接密钥</DialogTitle>
                  <DialogDescription>
                    仅在此窗口显示，关闭后清除。请勿分享给他人。
                  </DialogDescription>
                </DialogHeader>
                <code className="break-all select-text">{secret}</code>
              </DialogContent>
            </Dialog>
          </>
        )}
        {(manage || app) && (
          <>
            <Button variant="outline" onClick={() => setAvatar(true)}>
              更换头像
            </Button>
            <Dialog open={avatar} onOpenChange={setAvatar}>
              <DialogContent>
                <DialogTitle>更换头像</DialogTitle>
                <DialogDescription>裁剪后保存为 WebP 文件。</DialogDescription>
                <GroupAvatarPicker
                  formId="sdk-avatar"
                  onReadyChange={setReady}
                  saving={busy}
                  onSave={(bytes) =>
                    write(() => api.avatar({ targetId, type: app ? "app" : "group", id, bytes }))
                  }
                />
                <Button type="submit" form="sdk-avatar" disabled={!ready || busy}>
                  保存头像
                </Button>
              </DialogContent>
            </Dialog>
          </>
        )}
      </fieldset>
    </div>
  )
}
