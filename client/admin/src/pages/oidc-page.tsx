import { LoadingState } from "@/components/loading-state"
import { OIDCDelegationPanel } from "./oidc-delegation-panel"
import { KeyRoundIcon, PlusIcon, RefreshCwIcon } from "lucide-react"
import { useEffect, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  deleteOIDCClient,
  getOIDCSettings,
  OIDCRequestError,
  rotateOIDCSigningKey,
  resetOIDCClientSecret,
  saveOIDCClient,
  serviceTypeLabels,
  type OIDCServiceType,
  serviceScopeOptions,
  setOIDCEnabled,
  userScopeOptions,
  type OIDCClient,
  type OIDCSettings,
} from "@/lib/admin-oidc"

type Editor = {
  client: OIDCClient
  redirect: string
  logout: string
  create: boolean
}
const emptyClient = (): OIDCClient => ({
  client_id: "",
  name: "",
  service_type: "general",
  disabled: false,
  generation: 0,
  redirect_uris: [],
  post_logout_redirect_uris: [],
  backchannel_logout_uri: "",
  scopes: ["openid", "profile"],
  service_scopes: ["identity.sessions.check"],
  secret_configured: false,
})
const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean)

export default function OIDCPage() {
  const [settings, setSettings] = useState<OIDCSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [editor, setEditor] = useState<Editor | null>(null)
  const [formError, setFormError] = useState("")
  const [credential, setCredential] = useState<{
    id: string
    secret: string
  } | null>(null)
  const [confirmation, setConfirmation] = useState<{
    title: string
    description: string
    action: () => Promise<OIDCSettings>
  } | null>(null)

  async function load() {
    setLoading(true)
    try {
      setSettings(await getOIDCSettings())
      setError("")
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    let active = true
    getOIDCSettings()
      .then((value) => {
        if (active) setSettings(value)
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : "加载失败")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  async function apply(
    action: () => Promise<OIDCSettings>,
    closeEditor = false
  ) {
    setBusy(true)
    setFormError("")
    try {
      const result = await action()
      const { client_secret, client_id, ...state } = result
      setSettings(state)
      if (client_secret && client_id)
        setCredential({ id: client_id, secret: client_secret })
      setError("")
      setConfirmation(null)
      if (closeEditor) setEditor(null)
      toast.success("OIDC 配置已保存")
    } catch (e) {
      const message = e instanceof Error ? e.message : "保存失败"
      if (editor) setFormError(message)
      else setError(message)
      toast.error(message)
      if (e instanceof OIDCRequestError && e.status === 409) {
        // Confirmations capture a version and target snapshot. Require a new
        // confirmation after conflicts, even if reloading settings also fails.
        setConfirmation(null)
        try {
          setSettings(await getOIDCSettings())
        } catch {
          /* retain the editable form */
        }
      }
    } finally {
      setBusy(false)
    }
  }
  function edit(client?: OIDCClient) {
    const value = client ? structuredClone(client) : emptyClient()
    setFormError("")
    setEditor({
      client: value,
      redirect: value.redirect_uris.join("\n"),
      logout: value.post_logout_redirect_uris.join("\n"),
      create: !client,
    })
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!editor || !settings) return
    await apply(
      () =>
        saveOIDCClient(
          settings.version,
          {
            ...editor.client,
            redirect_uris: lines(editor.redirect),
            post_logout_redirect_uris: lines(editor.logout),
          },
          editor.create
        ),
      true
    )
  }
  function field(key: keyof OIDCClient, value: string) {
    if (editor)
      setEditor({ ...editor, client: { ...editor.client, [key]: value } })
  }
  function toggleScope(kind: "scopes" | "service_scopes", scope: string) {
    if (!editor) return
    const values = editor.client[kind]
    setEditor({
      ...editor,
      client: {
        ...editor.client,
        [kind]: values.includes(scope)
          ? values.filter((value) => value !== scope)
          : [...values, scope],
      },
    })
  }

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 pt-0 md:p-6 md:pt-0">
      <div>
        <h1 className="text-xl font-semibold">OIDC 身份服务</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          允许 MagicDoc 等已登记服务使用 MagicChat 账号登录。
        </p>
      </div>
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-4 rounded-lg border p-4 text-sm text-destructive"
        >
          <span>{error}</span>
          <Button variant="outline" disabled={loading || busy} onClick={load}>
            重新加载
          </Button>
        </div>
      )}
      {loading && (
        <LoadingState
          variant="compact"
          label="正在加载 OIDC 配置…"
          className="min-h-48 rounded-xl border bg-card"
        />
      )}
      {settings && (
        <>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>服务状态</CardTitle>
              <div className="flex items-center gap-3">
                <Label htmlFor="oidc-enabled">
                  {settings.enabled ? "已启用" : "未启用"}
                </Label>
                <Switch
                  id="oidc-enabled"
                  checked={settings.enabled}
                  disabled={busy || loading}
                  onCheckedChange={(enabled) => {
                    if (enabled)
                      void apply(() => setOIDCEnabled(settings.version, true))
                    else
                      setConfirmation({
                        title: "关闭 OIDC 身份服务",
                        description:
                          "关闭后，所有接入客户端的当前授权将撤销，关联文档会话需要重新登录。",
                        action: () => setOIDCEnabled(settings.version, false),
                      })
                  }}
                />
              </div>
            </CardHeader>
            <CardContent className="grid gap-4">
              <ReadOnlyField label="Issuer" value={settings.issuer} />
              <ReadOnlyField label="发现地址" value={settings.discovery_url} />
              <ReadOnlyField
                label="签名公钥地址（JWKS）"
                value={settings.jwks_url}
              />
              <p className="text-sm text-muted-foreground">
                服务地址来自 MagicChat
                的公开地址。保存配置后立即生效，无需重启。
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <div className="space-y-1">
                <CardTitle>接入客户端</CardTitle>
                <p className="text-sm text-muted-foreground">
                  登记回调地址和访问范围，使用 Client ID 与 Client Secret 接入。
                </p>
              </div>
              <Button disabled={busy || loading} onClick={() => edit()}>
                <PlusIcon />
                添加客户端
              </Button>
            </CardHeader>
            <CardContent>
              {!settings.clients.length ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  尚未登记客户端。添加 MagicDoc 的接入信息后，即可使用 MagicChat
                  账号登录。
                </p>
              ) : (
                <div className="divide-y">
                  {settings.clients.map((client) => (
                    <div
                      key={client.client_id}
                      className="flex flex-wrap items-center justify-between gap-4 py-4"
                    >
                      <div className="min-w-0 space-y-1">
                        <p className="font-medium">
                          {client.name || client.client_id}
                          <span className="ml-2 text-xs text-muted-foreground">
                            {client.disabled ? "已停用" : "已启用"}
                          </span>
                        </p>
                        <p className="text-sm break-all text-muted-foreground">
                          Client ID：{client.client_id}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          服务类型：
                          {serviceTypeLabels[client.service_type ?? "general"]}
                        </p>
                        <p className="text-xs break-all text-muted-foreground">
                          {client.redirect_uris.join(" · ")}
                        </p>
                        {!client.secret_configured && (
                          <p className="text-xs text-muted-foreground">
                            请重置 Secret 后配置接入方。
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            setConfirmation({
                              title: "重置 Client Secret",
                              description: `重置 ${client.name || client.client_id} 的 Secret 会撤销现有授权，接入方需更新配置。新 Secret 仅展示一次。`,
                              action: () =>
                                resetOIDCClientSecret(
                                  settings.version,
                                  client.client_id
                                ),
                            })
                          }
                        >
                          重置 Secret
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => edit(client)}
                        >
                          编辑
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            setConfirmation({
                              title: client.disabled
                                ? "启用客户端"
                                : "停用客户端",
                              description: client.disabled
                                ? "启用后允许此客户端发起新的登录，历史授权不会恢复。"
                                : "停用后，此客户端的现有授权和关联登录将失效。",
                              action: () =>
                                saveOIDCClient(
                                  settings.version,
                                  { ...client, disabled: !client.disabled },
                                  false
                                ),
                            })
                          }
                        >
                          {client.disabled ? "启用" : "停用"}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            setConfirmation({
                              title: "删除客户端",
                              description: `删除 ${client.name || client.client_id} 并撤销其现有授权。`,
                              action: () =>
                                deleteOIDCClient(
                                  settings.version,
                                  client.client_id
                                ),
                            })
                          }
                        >
                          删除
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <CardTitle className="flex items-center gap-2">
                <KeyRoundIcon className="size-4" />
                签名密钥
              </CardTitle>
              <Button
                variant="outline"
                disabled={busy || !settings.signing_keys.keys.length}
                onClick={() =>
                  setConfirmation({
                    title: "轮换签名密钥",
                    description:
                      "新签名使用新密钥，旧公钥继续保留供已有令牌验证。当前登录保持有效。",
                    action: () => rotateOIDCSigningKey(settings.version),
                  })
                }
              >
                <RefreshCwIcon />
                轮换密钥
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">
                签名密钥由服务端自动生成并保管。管理页面仅展示公钥标识。
              </p>
              {settings.signing_keys.keys.length ? (
                settings.signing_keys.keys.map((key, index) => (
                  <p
                    key={String(key.kid)}
                    className="font-mono text-xs break-all"
                  >
                    {String(key.kid)}{" "}
                    <span className="font-sans text-muted-foreground">
                      {index === 0 ? "当前签名密钥" : "历史验证公钥"}
                    </span>
                  </p>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  首次启用服务或添加客户端时自动生成。
                </p>
              )}
            </CardContent>
          </Card>
          {settings.delegation && settings.delegation_version && (
            <OIDCDelegationPanel
              key={`${settings.version}:${settings.delegation_version}`}
              settings={settings}
              onSaved={setSettings}
            />
          )}
        </>
      )}
      <Dialog
        open={credential !== null}
        onOpenChange={(open) => {
          if (!open) setCredential(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存 Client Secret</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            此 Secret 仅展示一次。请将 Client ID 和 Client Secret
            配置到接入方后端，认证方式选择 client_secret_basic。
          </p>
          <div className="grid gap-2">
            <Label htmlFor="oidc-created-id">Client ID</Label>
            <Input id="oidc-created-id" readOnly value={credential?.id ?? ""} />
            <Label htmlFor="oidc-created-secret">Client Secret</Label>
            <Input
              id="oidc-created-secret"
              readOnly
              autoComplete="off"
              value={credential?.secret ?? ""}
            />
          </div>
          <DialogFooter>
            <Button onClick={() => setCredential(null)}>已保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setEditor(null)
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editor?.create ? "添加客户端" : "编辑客户端"}
            </DialogTitle>
          </DialogHeader>
          {editor && (
            <form onSubmit={submit} className="grid gap-4">
              <EditField
                label="名称"
                id="oidc-name"
                value={editor.client.name}
                onChange={(v) => field("name", v)}
                required
              />
              <div className="grid gap-2">
                <Label htmlFor="oidc-service-type">服务类型</Label>
                <select
                  id="oidc-service-type"
                  value={editor.client.service_type ?? "general"}
                  disabled={busy}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  onChange={(event) =>
                    setEditor({
                      ...editor,
                      client: {
                        ...editor.client,
                        service_type: event.target.value as OIDCServiceType,
                      },
                    })
                  }
                >
                  {Object.entries(serviceTypeLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <p className="text-xs leading-5 text-muted-foreground">
                  决定用户委托中的业务权限目录。名称和 Client ID
                  不影响服务类型；通用服务使用自定义权限。
                </p>
                {!editor.create &&
                  (editor.client.service_type ?? "general") !==
                    (settings?.clients.find(
                      (c) => c.client_id === editor.client.client_id
                    )?.service_type ?? "general") && (
                    <p className="text-xs leading-5 text-destructive">
                      修改类型会移除该客户端的目标委托配置，需要重新添加目标并选择权限。
                    </p>
                  )}
              </div>
              <div className="grid gap-4">
                <EditField
                  label="Client ID"
                  id="oidc-client-id"
                  value={editor.client.client_id}
                  onChange={(v) => field("client_id", v)}
                  required
                  readOnly={!editor.create}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="oidc-redirect">登录回调地址</Label>
                <Textarea
                  id="oidc-redirect"
                  required
                  value={editor.redirect}
                  onChange={(e) =>
                    setEditor({ ...editor, redirect: e.target.value })
                  }
                  placeholder="https://docs.example.com/auth/oidc/callback"
                />
                <p className="text-xs text-muted-foreground">
                  每行一个精确 HTTP 或 HTTPS 地址。
                </p>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="oidc-logout">退出后回调地址（可选）</Label>
                <Textarea
                  id="oidc-logout"
                  value={editor.logout}
                  onChange={(e) =>
                    setEditor({ ...editor, logout: e.target.value })
                  }
                />
              </div>
              <EditField
                label="退出通知地址（可选）"
                id="oidc-backchannel"
                value={editor.client.backchannel_logout_uri}
                onChange={(v) => field("backchannel_logout_uri", v)}
              />
              <ScopeFields
                title="用户访问范围"
                options={userScopeOptions}
                selected={editor.client.scopes}
                onToggle={(value) => toggleScope("scopes", value)}
              />
              <ScopeFields
                title="服务访问范围"
                options={serviceScopeOptions}
                selected={editor.client.service_scopes}
                onToggle={(value) => toggleScope("service_scopes", value)}
              />
              {editor.create && (
                <p className="text-xs text-muted-foreground">
                  保存后自动生成 Client Secret，仅展示一次，请保存在接入方后端。
                </p>
              )}
              {!editor.create && (
                <p className="text-xs text-muted-foreground">
                  保存修改会撤销此客户端的现有授权，需要重新登录。
                </p>
              )}
              {formError && (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setEditor(null)}
                >
                  取消
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? "正在保存…" : "保存"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmation(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirmation?.title}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {confirmation?.description}
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmation(null)}
            >
              取消
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                if (confirmation) void apply(confirmation.action)
              }}
            >
              {busy ? "正在保存…" : "确认"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
function ReadOnlyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-1">
      <span className="text-sm font-medium">{label}</span>
      <code className="text-sm break-all text-muted-foreground">{value}</code>
    </div>
  )
}
function EditField({
  label,
  id,
  value,
  onChange,
  required,
  readOnly,
}: {
  label: string
  id: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  readOnly?: boolean
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={value}
        required={required}
        readOnly={readOnly}
        maxLength={1024}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}
function ScopeFields({
  title,
  options,
  selected,
  onToggle,
}: {
  title: string
  options: readonly (readonly [string, string])[]
  selected: string[]
  onToggle: (value: string) => void
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-sm font-medium">{title}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(([scope, label]) => (
          <label key={scope} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(scope)}
              disabled={scope === "openid"}
              onChange={() => onToggle(scope)}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
