import { useEffect, useState, type FormEvent } from "react"
import { toast } from "sonner"
import { SaveIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { LoadingState } from "@/components/loading-state"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import {
  getSettingsPageLayoutClassName,
  getSettingsCardClassName,
} from "@/lib/settings-layout"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  requestModuleSettings,
  type ModuleSettings,
} from "@/lib/module-settings"

export default function ModulesPage() {
  const [saved, setSaved] = useState<ModuleSettings | null>(null)
  const [form, setForm] = useState<ModuleSettings>({
    document_service_url: "",
    meeting_public_url: "",
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let ignore = false
    setLoading(true)
    requestModuleSettings()
      .then((value) => {
        if (ignore) return
        setSaved(value)
        setForm(value)
        setError("")
      })
      .catch((error) => {
        if (!ignore)
          setError(error instanceof Error ? error.message : "读取配置失败")
      })
      .finally(() => {
        if (!ignore) setLoading(false)
      })
    return () => {
      ignore = true
    }
  }, [attempt])
  async function save(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError("")
    try {
      const value = await requestModuleSettings(form)
      setSaved(value)
      setForm(value)
      toast.success("功能模块配置已保存")
    } catch (error) {
      setError(error instanceof Error ? error.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }
  const changed = JSON.stringify(form) !== JSON.stringify(saved)
  return (
    <form
      onSubmit={save}
      className={getSettingsPageLayoutClassName() + " content-start"}
    >
      <Card className={getSettingsCardClassName()}>
        <CardHeader>
          <CardTitle>文档服务</CardTitle>
          <CardDescription>
            配置独立部署的 MagicDoc
            服务。地址留空时，客户端隐藏文档入口，已有文档数据保留。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="document-service-url">
                文档服务地址
              </FieldLabel>
              <Input
                id="document-service-url"
                type="url"
                placeholder="http://10.10.4.141:18084"
                value={form.document_service_url}
                disabled={loading || saving || !saved}
                onChange={(e) =>
                  setForm({ ...form, document_service_url: e.target.value })
                }
              />
              <FieldDescription>
                填写客户端可直接访问的 MagicDoc 地址，支持 HTTP 和
                HTTPS，仅填写协议、主机和端口。
              </FieldDescription>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
      <Card className={getSettingsCardClassName()}>
        <CardHeader>
          <CardTitle>会议服务</CardTitle>
          <CardDescription>
            配置独立部署的 MagicMeet
            客户端访问地址。留空时，客户端隐藏通话、会议及来电设置入口，已有会议记录保留。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="meeting-public-url">会议服务地址</FieldLabel>
              <Input
                id="meeting-public-url"
                type="url"
                placeholder="https://meet.example.com"
                value={form.meeting_public_url}
                disabled={loading || saving || !saved}
                onChange={(e) =>
                  setForm({ ...form, meeting_public_url: e.target.value })
                }
              />
              <FieldDescription>
                填写客户端可直接访问的 MagicMeet 地址，支持 HTTP 和
                HTTPS，仅填写协议、主机和端口。
              </FieldDescription>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
      <div className="flex min-w-0 flex-col gap-3 lg:col-span-2">
        {loading && (
          <LoadingState
            variant="inline"
            label="正在加载功能模块配置"
            className="justify-start"
          />
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={
              loading ||
              saving ||
              !saved ||
              (!form.document_service_url && !form.meeting_public_url)
            }
            onClick={() =>
              setForm({
                document_service_url: "",
                meeting_public_url: "",
              })
            }
          >
            清空全部
          </Button>
          {saved && changed && (
            <Button type="submit" disabled={loading || saving}>
              {saving ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SaveIcon data-icon="inline-start" />
              )}
              保存
            </Button>
          )}
          {!saved && !loading && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setAttempt((value) => value + 1)}
            >
              重新加载
            </Button>
          )}
        </div>
      </div>
    </form>
  )
}
