import { useId, useRef, useState } from "react"
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckIcon,
  KeyRoundIcon,
  PlusIcon,
  SendIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"
import { Popover } from "@base-ui/react/popover"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  saveOIDCDelegation,
  rotateDelegationSigningKey,
  OIDCRequestError,
  getOIDCSettings,
  type DelegationConfig,
  type OIDCSettings,
  serviceTypeLabels,
} from "@/lib/admin-oidc"
import { DelegationPermissions } from "./delegation-permissions"

function editable(s: OIDCSettings): DelegationConfig {
  const d = s.delegation!
  return structuredClone({
    enabled: d.enabled,
    senders: d.senders.map(({ client_id }) => ({ client_id })),
    resources: d.resources.map(({ client_id, enabled, scopes }) => ({
      client_id,
      enabled,
      scopes,
    })),
  })
}
export function OIDCDelegationPanel({
  settings,
  onSaved,
}: {
  settings: OIDCSettings
  onSaved: (s: OIDCSettings) => void
}) {
  const [draft, setDraft] = useState(() => editable(settings))
  const [expandedTargets, setExpandedTargets] = useState<string[]>(() =>
    settings
      .delegation!.resources.filter(
        (r, _, resources) => resources.length === 1 || !r.scopes.length
      )
      .map((r) => r.client_id)
  )
  const [reapprove, setReapprove] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [confirmation, setConfirmation] = useState<"save" | "rotate" | null>(
    null
  )
  const [picker, setPicker] = useState<{
    kind: "source" | "target"
    selected: string[]
    query: string
  } | null>(null)
  const pickerTrigger = useRef<HTMLElement | null>(null)
  const [pickerHandle] = useState(() => Popover.createHandle())
  const id = useId()
  const clients = settings.clients.filter(
    (c) => !c.disabled && c.secret_configured
  )
  const mismatches = settings.delegation!.bindings.filter((b) => b.mismatch)
  const clientName = (value: string) =>
    settings.clients.find((c) => c.client_id === value)?.name ||
    value ||
    "选择服务"
  const availableSources = clients.filter(
    (c) => !draft.senders.some((s) => s.client_id === c.client_id)
  )
  const availableTargets = clients.filter(
    (c) => !draft.resources.some((r) => r.client_id === c.client_id)
  )
  const targetOptions = settings.clients
    .filter((c) => !draft.resources.some((r) => r.client_id === c.client_id))
    .map((c) => ({
      ...c,
      unavailable: c.disabled
        ? "已停用"
        : !c.secret_configured
          ? "未配置凭据"
          : "",
    }))
  const pickerEntries =
    picker?.kind === "source"
      ? settings.clients
          .filter(
            (c) => !draft.senders.some((s) => s.client_id === c.client_id)
          )
          .map((c) => ({
            ...c,
            unavailable: c.disabled
              ? "已停用"
              : !c.secret_configured
                ? "未配置凭据"
                : "",
          }))
      : targetOptions
  const pickerOptions =
    picker?.kind === "source" ? availableSources : availableTargets
  const pickerTitle = `添加${picker?.kind === "source" ? "来源" : "目标"}服务`
  function openPicker(kind: "source" | "target", trigger: HTMLElement) {
    pickerTrigger.current = trigger
    setPicker({ kind, selected: [], query: "" })
  }
  const pickerValid =
    Boolean(picker?.selected.length) &&
    (picker?.selected.every((id) =>
      pickerOptions.some((c) => c.client_id === id)
    ) ??
      false)
  function confirmPicker() {
    if (!picker || !pickerValid) return
    if (picker.kind === "source") {
      changeDraft({
        ...draft,
        senders: [
          ...draft.senders,
          ...picker.selected.map((client_id) => ({ client_id })),
        ],
      })
    } else {
      setExpandedTargets((current) => [...current, ...picker.selected])
      changeDraft({
        ...draft,
        resources: [
          ...draft.resources,
          ...picker.selected.map((client_id) => ({
            client_id,
            enabled: false,
            scopes: [],
          })),
        ],
      })
    }
    setPicker(null)
  }
  const hasDraftEdits =
    JSON.stringify(draft) !== JSON.stringify(editable(settings)) ||
    reapprove.length > 0
  const needsSave = settings.delegation!.approval_required || hasDraftEdits
  const invalid =
    draft.senders.some(
      (s, i) =>
        !s.client_id ||
        draft.senders.some(
          (other, j) => j !== i && other.client_id === s.client_id
        )
    ) ||
    draft.resources.some(
      (r, i) =>
        !r.client_id ||
        !r.scopes.length ||
        r.scopes.length > 100 ||
        r.scopes.some(
          (scope) =>
            scope.length > 120 ||
            !/^[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z0-9_.:-]+$/.test(scope) ||
            scope.includes("*")
        ) ||
        draft.resources.some(
          (other, j) => j !== i && other.client_id === r.client_id
        )
    )
  const changeDraft = (next: DelegationConfig) => {
    setDraft(next)
    setError("")
  }
  async function save() {
    if (!confirmation) return
    setBusy(true)
    setError("")
    try {
      const s =
        confirmation === "rotate"
          ? await rotateDelegationSigningKey(
              settings.version,
              settings.delegation_version!
            )
          : await saveOIDCDelegation(
              settings.version,
              settings.delegation_version!,
              draft,
              reapprove,
              settings.delegation!.approval_required ?? false
            )
      toast.success(
        confirmation === "rotate" ? "委托签名密钥已轮换" : "委托配置已保存"
      )
      setDraft(editable(s))
      setReapprove([])
      setConfirmation(null)
      onSaved(s)
    } catch (e) {
      setError(e instanceof Error ? e.message : "委托配置保存失败")
      setConfirmation(null)
      if (e instanceof OIDCRequestError && e.status === 409) {
        try {
          const s = await getOIDCSettings()
          onSaved(s)
          setDraft(editable(s))
          setReapprove([])
          setError("配置已被更新，已加载最新内容，请重新检查后保存。")
          toast.error("配置已被更新，已加载最新内容，请重新检查后保存。")
        } catch {
          /* retain the draft for retry */
        }
      }
    } finally {
      setBusy(false)
    }
  }
  function serviceIdentity(value: string) {
    const name = clientName(value)
    return (
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-sm font-medium" title={name}>
          {name}
        </p>
        {name !== value && (
          <p
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={value}
          >
            {value}
          </p>
        )}
        {!clients.some((c) => c.client_id === value) && (
          <p className="text-xs text-muted-foreground">服务不可用</p>
        )}
      </div>
    )
  }
  return (
    <>
      <Card>
        <CardHeader className="gap-4 sm:flex sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2">
              <ShieldCheckIcon
                aria-hidden="true"
                className="size-4 text-muted-foreground"
              />
              跨服务用户委托
            </CardTitle>
            <CardDescription>
              让来源服务代表登录用户，调用目标服务开放的业务操作。
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <label htmlFor={id} className="text-sm text-muted-foreground">
              启用用户委托
            </label>
            <Switch
              id={id}
              aria-label="启用用户委托"
              checked={draft.enabled}
              disabled={busy}
              onCheckedChange={(enabled) => changeDraft({ ...draft, enabled })}
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">
              {draft.senders.length} 个来源服务
            </span>
            <ArrowRightIcon aria-hidden="true" className="size-4" />
            <span className="font-medium text-foreground">
              {draft.resources.filter((r) => r.enabled).length} 个已启用目标
            </span>
            <span className="sm:ml-auto">
              {draft.enabled ? "保存后生效" : "当前暂停委托，仍可编辑配置"}
            </span>
          </div>
          {settings.delegation!.approval_required && (
            <div
              role="alert"
              className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-sm"
            >
              <p className="font-medium">升级后的委托访问范围需要确认</p>
              <p className="text-xs leading-5 text-muted-foreground">
                旧版委托已暂停。新模式允许全部已登记来源代表当前登录用户访问所有已启用目标；请检查来源、目标和权限后保存，再启用委托。目标仍会检查用户的资源权限。
              </p>
            </div>
          )}
          {mismatches.length > 0 && (
            <div
              role="alert"
              className="space-y-3 rounded-lg border border-destructive/25 bg-destructive/5 p-4"
            >
              <div className="flex items-start gap-2">
                <AlertCircleIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-destructive"
                />
                <div>
                  <p className="text-sm font-medium">服务登记已变更</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    以下服务的实例失配，委托暂不可用。核对后勾选重新登记；受影响目标将保存为关闭状态。
                  </p>
                </div>
              </div>
              {mismatches.map((b) => (
                <label
                  key={b.client_id}
                  className="flex cursor-pointer items-center gap-3 text-sm"
                >
                  <Checkbox
                    aria-label={`重新登记 ${b.client_id}`}
                    disabled={
                      busy || !clients.some((c) => c.client_id === b.client_id)
                    }
                    checked={reapprove.includes(b.client_id)}
                    onCheckedChange={(checked) =>
                      setReapprove(
                        checked
                          ? [...reapprove, b.client_id]
                          : reapprove.filter((v) => v !== b.client_id)
                      )
                    }
                  />
                  <span>
                    {clientName(b.client_id)}{" "}
                    <span className="text-xs text-muted-foreground">
                      {b.client_id}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <section aria-label="来源服务" className="min-w-0 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">来源服务</h3>
                <Popover.Trigger
                  handle={pickerHandle}
                  data-picker-kind="source"
                  disabled={busy || !availableSources.length}
                  render={<Button size="sm" variant="outline" />}
                >
                  <PlusIcon aria-hidden="true" />
                  添加来源
                </Popover.Trigger>
              </div>
              <p className="min-h-10 text-xs leading-5 text-muted-foreground">
                哪些服务可以代表用户发起调用。
              </p>
              {draft.senders.length ? (
                <div className="divide-y rounded-lg border">
                  {draft.senders.map((s, i) => (
                    <div
                      key={s.client_id}
                      className="flex items-center gap-2 p-3"
                    >
                      {serviceIdentity(s.client_id)}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`移除来源 ${clientName(s.client_id)}`}
                        disabled={busy}
                        onClick={() =>
                          changeDraft({
                            ...draft,
                            senders: draft.senders.filter((_, j) => j !== i),
                          })
                        }
                      >
                        <Trash2Icon className="text-muted-foreground" />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <DelegationEmptyState source />
              )}
              {!clients.length && (
                <p className="text-xs leading-5 text-muted-foreground">
                  请先在接入客户端中登记服务，并配置凭据。
                </p>
              )}
            </section>
            <section aria-label="目标服务" className="min-w-0 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">目标服务与权限</h3>
                <Popover.Trigger
                  handle={pickerHandle}
                  data-picker-kind="target"
                  disabled={busy || !targetOptions.length}
                  render={<Button size="sm" variant="outline" />}
                >
                  <PlusIcon aria-hidden="true" />
                  添加目标
                </Popover.Trigger>
              </div>
              <p className="min-h-10 text-xs leading-5 text-muted-foreground">
                已登记来源可以访问所有已启用目标，具体资源仍按用户权限检查。
              </p>
              {!draft.resources.length && <DelegationEmptyState />}
              {draft.resources.map((r, i) => (
                <details
                  key={r.client_id}
                  open={expandedTargets.includes(r.client_id)}
                  className="group rounded-lg border"
                >
                  <summary
                    onClick={(event) => {
                      event.preventDefault()
                      setExpandedTargets((current) =>
                        current.includes(r.client_id)
                          ? current.filter((id) => id !== r.client_id)
                          : [...current, r.client_id]
                      )
                    }}
                    className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">
                        {clientName(r.client_id)}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        已选 {r.scopes.length} 项操作
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <Badge variant={r.enabled ? "secondary" : "outline"}>
                        {r.enabled ? "已启用" : "未启用"}
                      </Badge>
                      <span
                        aria-hidden="true"
                        className="text-muted-foreground group-open:rotate-90"
                      >
                        ›
                      </span>
                    </span>
                  </summary>
                  <div className="space-y-4 border-t p-4">
                    <div className="flex items-center gap-3">
                      {serviceIdentity(r.client_id)}

                      <Switch
                        aria-label={`启用目标 ${clientName(r.client_id)}`}
                        checked={r.enabled}
                        disabled={busy || !r.scopes.length}
                        onCheckedChange={(enabled) =>
                          changeDraft({
                            ...draft,
                            resources: draft.resources.map((r, j) =>
                              j === i ? { ...r, enabled } : r
                            ),
                          })
                        }
                      />
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`移除目标 ${clientName(r.client_id)}`}
                        disabled={busy}
                        onClick={() =>
                          changeDraft({
                            ...draft,
                            resources: draft.resources.filter(
                              (_, j) => j !== i
                            ),
                          })
                        }
                      >
                        <Trash2Icon className="text-muted-foreground" />
                      </Button>
                    </div>
                    <DelegationPermissions
                      serviceType={
                        settings.clients.find(
                          (c) => c.client_id === r.client_id
                        )?.service_type ?? "general"
                      }
                      catalog={settings.delegation!.scope_catalog ?? []}
                      selected={r.scopes}
                      disabled={busy}
                      onChange={(scopes) =>
                        changeDraft({
                          ...draft,
                          resources: draft.resources.map((r, j) =>
                            j === i
                              ? {
                                  ...r,
                                  scopes,
                                  enabled: scopes.length > 0 && r.enabled,
                                }
                              : r
                          ),
                        })
                      }
                    />
                    {!r.scopes.length && (
                      <p className="text-xs text-muted-foreground">
                        至少选择一项操作后，才能启用目标并保存。
                      </p>
                    )}
                  </div>
                </details>
              ))}
            </section>
          </div>
          {error && (
            <p
              role="alert"
              className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p
              role="status"
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              {hasDraftEdits ? (
                "有未保存的更改"
              ) : settings.delegation!.approval_required ? (
                "待确认升级后的访问范围"
              ) : (
                <>
                  <CheckIcon aria-hidden="true" className="size-3.5" />
                  配置已保存
                </>
              )}
            </p>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                disabled={busy || !hasDraftEdits}
                onClick={() => {
                  setDraft(editable(settings))
                  setReapprove([])
                  setError("")
                }}
              >
                重置
              </Button>
              <Button
                disabled={busy || !needsSave || invalid}
                onClick={() => setConfirmation("save")}
              >
                {busy
                  ? "正在保存…"
                  : reapprove.length
                    ? "重新批准并保存"
                    : "保存委托配置"}
              </Button>
            </div>
          </div>
          <details className="border-t pt-4 text-sm">
            <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
              维护操作
            </summary>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/30 p-3">
              <div>
                <p className="text-sm">委托签名密钥</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  轮换将移除全部旧密钥，使现有委托授权和令牌失效，需重新授权。
                </p>
                {hasDraftEdits && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    请先保存或重置当前更改，再轮换密钥。
                  </p>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || hasDraftEdits}
                onClick={() => setConfirmation("rotate")}
              >
                <KeyRoundIcon aria-hidden="true" />
                轮换委托签名密钥
              </Button>
            </div>
          </details>
        </CardContent>
      </Card>
      <Popover.Root
        handle={pickerHandle}
        open={picker !== null}
        onOpenChange={(open, details) => {
          if (!open) {
            setPicker(null)
            return
          }
          const trigger = details.trigger
          if (trigger instanceof HTMLElement)
            openPicker(
              trigger.dataset.pickerKind === "source" ? "source" : "target",
              trigger
            )
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={pickerTrigger}
            side="bottom"
            align="end"
            sideOffset={8}
            collisionPadding={16}
            className="z-50"
          >
            <Popover.Popup
              finalFocus={pickerTrigger}
              className="flex max-h-[min(28rem,var(--available-height))] w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-y-auto rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg outline-none"
            >
              <Popover.Title className="font-medium">
                {pickerTitle}
              </Popover.Title>
              <Popover.Description className="text-xs leading-5 text-muted-foreground">
                勾选需要添加的服务，可多选；确认后保存配置生效。
              </Popover.Description>
              <Input
                aria-label="搜索服务"
                placeholder="搜索服务名称或 Client ID…"
                value={picker?.query ?? ""}
                onChange={(event) =>
                  setPicker(picker && { ...picker, query: event.target.value })
                }
              />
              <div
                role="group"
                aria-label={
                  picker?.kind === "source" ? "选择来源服务" : "选择目标服务"
                }
                className="grid min-h-0 gap-2 overflow-y-auto overscroll-contain p-1"
              >
                {pickerEntries
                  .filter((c) =>
                    `${c.name} ${c.client_id} ${serviceTypeLabels[c.service_type ?? "general"]}`
                      .toLowerCase()
                      .includes(picker?.query.trim().toLowerCase() ?? "")
                  )
                  .map((c) => (
                    <label
                      key={c.client_id}
                      className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 hover:bg-muted/50 has-data-checked:border-primary has-data-checked:bg-muted/50 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-60"
                    >
                      <Checkbox
                        checked={
                          picker?.selected.includes(c.client_id) ?? false
                        }
                        disabled={Boolean(c.unavailable)}
                        onCheckedChange={(checked) =>
                          setPicker(
                            (current) =>
                              current && {
                                ...current,
                                selected: checked
                                  ? [
                                      ...new Set([
                                        ...current.selected,
                                        c.client_id,
                                      ]),
                                    ]
                                  : current.selected.filter(
                                      (id) => id !== c.client_id
                                    ),
                              }
                          )
                        }
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {c.name || c.client_id}
                        </span>
                        {c.name && c.name !== c.client_id && (
                          <span className="block truncate font-mono text-[11px] text-muted-foreground">
                            {c.client_id}
                          </span>
                        )}
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {serviceTypeLabels[c.service_type ?? "general"]}
                          {c.unavailable ? ` · ${c.unavailable}` : ""}
                        </span>
                      </span>
                    </label>
                  ))}
              </div>
              {!pickerEntries.some((c) =>
                `${c.name} ${c.client_id} ${serviceTypeLabels[c.service_type ?? "general"]}`
                  .toLowerCase()
                  .includes(picker?.query.trim().toLowerCase() ?? "")
              ) && (
                <p
                  role="status"
                  className="py-4 text-center text-xs text-muted-foreground"
                >
                  没有匹配的服务
                </p>
              )}
              <p className="text-xs leading-5 text-muted-foreground">
                只显示已登记客户端；服务类型请在接入客户端中设置。
              </p>
              <div className="flex items-center justify-end gap-2 border-t pt-3">
                <span
                  role="status"
                  className="mr-auto text-xs text-muted-foreground"
                >
                  已选 {picker?.selected.length ?? 0} 项
                </span>
                <Popover.Close render={<Button variant="ghost" size="sm" />}>
                  取消
                </Popover.Close>
                <Button
                  size="sm"
                  disabled={!pickerValid}
                  onClick={confirmPicker}
                >
                  确认添加
                </Button>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <Dialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmation(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirmation === "rotate" ? "轮换委托签名密钥" : "保存委托配置"}
            </DialogTitle>
            <DialogDescription>
              {confirmation === "rotate"
                ? "全部旧委托签名密钥及公钥将被移除，现有委托授权和令牌失效，需重新授权后继续使用。普通登录签名密钥不受影响。"
                : settings.delegation!.approval_required
                  ? "确认采用新访问范围：全部已登记来源可代表当前登录用户访问所有已启用目标，旧版定向和用户名单限制不再适用。目标仍检查用户的资源权限。"
                  : reapprove.length
                    ? `重新登记 ${reapprove.map(clientName).join("、")}，受影响目标将关闭，旧授权不会恢复。`
                    : "更改将应用于跨服务调用。扩大的权限需要用户重新授权后才能使用。"}
            </DialogDescription>
          </DialogHeader>
          {confirmation === "save" && (
            <div className="rounded-lg bg-muted/50 p-3 text-sm">
              <p>用户委托：{draft.enabled ? "启用" : "关闭"}</p>
              <p className="mt-1 text-muted-foreground">
                {draft.senders.length} 个来源 · {draft.resources.length} 个目标
                · {draft.resources.filter((r) => r.enabled).length} 个目标启用
              </p>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmation(null)}
            >
              取消
            </Button>
            <Button disabled={busy} onClick={() => void save()}>
              {busy
                ? "正在保存…"
                : confirmation === "rotate"
                  ? "确认轮换"
                  : "确认保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function DelegationEmptyState({ source = false }: { source?: boolean }) {
  const Icon = source ? SendIcon : ShieldCheckIcon
  return (
    <div
      aria-label={source ? "来源服务空状态" : "目标服务空状态"}
      className="flex min-h-40 flex-col items-center justify-center rounded-lg border border-dashed p-6 text-center"
    >
      <Icon aria-hidden="true" className="mb-2 size-6 text-muted-foreground" />
      <p className="text-sm font-medium">
        {source ? "尚未添加来源服务" : "尚未添加目标服务"}
      </p>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {source
          ? "添加可代表用户发起调用的服务。"
          : "添加后选择允许的操作，再启用目标。"}
      </p>
    </div>
  )
}
