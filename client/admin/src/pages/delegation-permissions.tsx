import { useId, useState } from "react"
import { SearchIcon, XIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import type { OIDCServiceType } from "@/lib/admin-oidc"

type Permission = { scope: string; description: string }
const groupNames: Record<string, string> = {
  documents: "文档",
  content: "正文",
  spaces: "空间",
  folders: "目录",
  permissions: "成员与权限",
  links: "分享链接",
  meetings: "会议",
  invitations: "邀请",
  participants: "参会者",
  microphone: "开麦提示",
  preferences: "偏好设置",
}

export function DelegationPermissions({
  serviceType,
  catalog,
  selected,
  disabled,
  onChange,
}: {
  serviceType: OIDCServiceType
  catalog: Permission[]
  selected: string[]
  disabled: boolean
  onChange: (value: string[]) => void
}) {
  const [search, setSearch] = useState("")
  const [custom, setCustom] = useState("")
  const [error, setError] = useState("")
  const id = useId()
  const namespace =
    serviceType === "document"
      ? "magicdoc"
      : serviceType === "meeting"
        ? "magicmeet"
        : null
  const options = catalog.filter(
    (option) => namespace && option.scope.startsWith(namespace + ".")
  )
  const known = new Set(options.map((option) => option.scope))
  const customScopes = selected.filter((scope) => !known.has(scope))
  const groups = new Map<string, Permission[]>()
  for (const option of options) {
    const key = option.scope.split(".").slice(0, 2).join(".")
    groups.set(key, [...(groups.get(key) ?? []), option])
  }
  const query = search.trim().toLowerCase()
  const matches = (option: Permission) =>
    (option.scope + " " + option.description).toLowerCase().includes(query)
  const resultCount = options.filter(matches).length
  const addCustom = () => {
    const values = custom.split(/[\s,]+/).filter(Boolean)
    if (!values.length || disabled) return
    if (
      values.some(
        (scope) =>
          scope.length > 120 ||
          !/^[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z0-9_.:-]+$/.test(scope)
      )
    ) {
      setError(
        "权限标识需使用 service.resources.read 格式，最长 120 个字符，不支持通配符。"
      )
      return
    }
    if (
      values.some(
        (scope) =>
          (namespace || /^(magicdoc|magicmeet)\./i.test(scope)) &&
          (namespace
            ? !known.has(scope)
            : !catalog.some((option) => option.scope === scope))
      )
    ) {
      setError("文档和会议服务仅支持预设操作，请从权限列表中选择。")
      return
    }
    const next = [...new Set([...selected, ...values])]
    if (next.length > 100) {
      setError("每个目标最多选择 100 项操作。")
      return
    }
    onChange(next)
    setCustom("")
    setError("")
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          允许的操作<Badge variant="secondary">已选 {selected.length} 项</Badge>
        </div>
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled || !selected.length}
          onClick={() => onChange([])}
        >
          清空选择
        </Button>
      </div>
      {options.length > 0 && (
        <div className="relative">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground"
          />
          <Input
            aria-label="搜索业务权限"
            placeholder="搜索操作名称或权限标识…"
            value={search}
            disabled={disabled}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
      )}
      <div
        role="region"
        aria-label="业务权限列表"
        tabIndex={0}
        className="max-h-80 space-y-2 overflow-y-auto overscroll-contain rounded-lg pr-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {[...groups].map(([group, items], index) => {
          const visible = items.filter(matches)
          if (!visible.length) return null
          const allSelected = visible.every((option) =>
            selected.includes(option.scope)
          )
          const [service, category] = group.split(".")
          return (
            <details
              key={group}
              open={
                Boolean(query) ||
                index === 0 ||
                items.some((option) => selected.includes(option.scope))
              }
              className="group/permissions rounded-lg border"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="text-xs text-muted-foreground group-open/permissions:rotate-90"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  {groupNames[category] ?? category}
                  {!namespace && (
                    <span className="text-xs text-muted-foreground">
                      {service === "magicdoc"
                        ? "文档服务"
                        : service === "magicmeet"
                          ? "会议服务"
                          : service}
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground">
                  {
                    items.filter((option) => selected.includes(option.scope))
                      .length
                  }
                  /{items.length}
                </span>
              </summary>
              <div className="border-t px-3 pb-3">
                <div className="flex justify-end py-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={disabled}
                    aria-label={`${allSelected ? "取消选择" : "选择"}${groupNames[category] ?? category}组${query ? "匹配" : "全部"}权限`}
                    onClick={() => {
                      const scopes = visible.map((option) => option.scope)
                      onChange(
                        allSelected
                          ? selected.filter((scope) => !scopes.includes(scope))
                          : [...new Set([...selected, ...scopes])]
                      )
                    }}
                  >
                    {allSelected ? "取消本组" : "选择本组"}
                  </Button>
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  {visible.map((option) => (
                    <label
                      key={option.scope}
                      className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-muted/50 has-data-checked:bg-muted/60 has-data-disabled:cursor-not-allowed"
                    >
                      <Checkbox
                        aria-label={option.scope}
                        className="mt-0.5"
                        checked={selected.includes(option.scope)}
                        disabled={disabled}
                        onCheckedChange={(checked) =>
                          onChange(
                            checked
                              ? [...new Set([...selected, option.scope])]
                              : selected.filter(
                                  (scope) => scope !== option.scope
                                )
                          )
                        }
                      />
                      <span className="min-w-0 text-sm leading-5">
                        {option.description}
                        <code className="mt-0.5 block text-[11px] leading-4 break-all text-muted-foreground">
                          {option.scope}
                        </code>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </details>
          )
        })}
        {options.length > 0 && resultCount === 0 && (
          <p
            role="status"
            className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground"
          >
            没有匹配的操作，试试其他关键词。
          </p>
        )}
        {!options.length && (
          <p className="text-sm text-muted-foreground">
            暂无预设操作，请添加该服务支持的权限标识。
          </p>
        )}
      </div>
      <details
        className="text-sm"
        open={!options.length || customScopes.length > 0 || undefined}
      >
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          自定义权限{customScopes.length ? `（${customScopes.length}）` : ""}
        </summary>
        <div className="mt-3 space-y-3 rounded-lg bg-muted/30 p-3">
          {customScopes.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {customScopes.map((scope) => (
                <Badge
                  key={scope}
                  variant="outline"
                  className="h-auto max-w-full gap-1 rounded-md py-1"
                >
                  <code className="min-w-0 break-all whitespace-normal">
                    {scope}
                  </code>
                  <button
                    type="button"
                    aria-label={`移除权限 ${scope}`}
                    disabled={disabled}
                    className="shrink-0 rounded-sm p-0.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={() =>
                      onChange(selected.filter((value) => value !== scope))
                    }
                  >
                    <XIcon className="size-3" />
                  </button>
                </Badge>
              ))}
            </div>
          )}
          <label htmlFor={id} className="text-xs text-muted-foreground">
            填写目标服务支持的权限标识，多个用空格分隔。
          </label>
          <div className="flex gap-2">
            <Input
              id={id}
              aria-label="自定义业务权限"
              placeholder="例如 service.resources.read"
              value={custom}
              disabled={disabled}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(e) => {
                setCustom(e.target.value)
                setError("")
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  addCustom()
                }
              }}
            />
            <Button
              variant="outline"
              disabled={disabled || !custom.trim()}
              onClick={addCustom}
            >
              添加
            </Button>
          </div>
          {error && (
            <p
              id={`${id}-error`}
              role="alert"
              className="text-xs text-destructive"
            >
              {error}
            </p>
          )}
        </div>
      </details>
      <p className="text-xs leading-5 text-muted-foreground">
        只选择实际需要的操作。读取与写入分别授权，具体资源的访问权限由目标服务检查。
      </p>
    </div>
  )
}
