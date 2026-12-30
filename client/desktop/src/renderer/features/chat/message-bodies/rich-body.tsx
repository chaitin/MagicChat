import { parseDocumentLink } from "../../../../../../shared/document-workspace"
import { openDocument } from "../../documents/document-navigation"
import {
  documentCardPresentation,
  type DocumentCardMetadata,
} from "../../../../../../shared/resource-card"
import { ResourceCardContent } from "@/components/resource-card-content"
import { useId, useState, type ReactNode } from "react"
import { parseContactLink } from "../../../../../../shared/contact-links"
import { cardDisplayTitle } from "../../../../../../shared/card-title"
import { parseTaskLink } from "../../../../../../shared/task-links"
import type { ChatTarget } from "../../../../shared/sdk-compose"
import { openContactEvent } from "@/components/send-namecard-button"
import {
  CalendarCheckIcon,
  Copy01Icon,
  ExternalLinkIcon,
  ContactIcon,
  DotIcon,
  Loading03Icon,
} from "@hugeicons/core-free-icons"
import type { DesktopMessageBody, DesktopMessageChoiceState } from "../../../../shared/account-data"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { cn } from "@/lib/utils"
import { MarkdownBody, TextBody } from "./text-body"

export function LinkBody({
  title,
  url,
  flush = false,
}: {
  title: string
  url: string
  flush?: boolean
}) {
  const { showToast } = useAnimatedToast()

  async function openLink() {
    if (typeof window.desktop?.openWebLink !== "function") {
      showToast({ status: "error", title: "请重启桌面端后再打开链接" })
      return
    }
    try {
      const result = await window.desktop.openWebLink(url)
      if (!result.ok) showToast({ status: "error", title: result.error.message })
    } catch {
      showToast({ status: "error", title: "无法打开链接" })
    }
  }

  async function copyLink() {
    try {
      const result = await window.desktop!.copyText(url)
      if (!result.ok) throw new Error(result.error.message)
      showToast({ status: "success", title: "链接已复制" })
    } catch {
      showToast({ status: "error", title: "复制链接失败" })
    }
  }

  return (
    <div className="relative w-80 max-w-full">
      <button
        type="button"
        className={cn(
          "flex w-full cursor-pointer items-center gap-3 text-left",
          flush && "px-3 py-2.5",
        )}
        onClick={() => void openLink()}
      >
        <HugeiconsIcon
          icon={ExternalLinkIcon}
          className="size-7 shrink-0 text-foreground"
          strokeWidth={1.5}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate pr-7">{title}</span>
          <span className="block max-w-full truncate text-xs text-muted-foreground" title={url}>
            {url}
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label="复制链接"
        title="复制链接"
        className={cn(
          "absolute right-0 top-0 flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
          flush && "right-3 top-2.5",
        )}
        onClick={() => void copyLink()}
      >
        <HugeiconsIcon icon={Copy01Icon} className="size-3.5" strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  )
}

export function CardBody({
  format,
  source,
  targetId,
  cardSource,
  onOpenProject,
  title,
  description,
  url,
}: {
  title: string
  description: string
  url: string
  targetId: string
  format?: DocumentCardMetadata["format"]
  source?: DocumentCardMetadata["source"]
  cardSource?: ChatTarget | null
  onOpenProject?: () => void
}) {
  const { showToast } = useAnimatedToast()

  async function openLink() {
    if (typeof window.desktop?.openWebLink !== "function") {
      showToast({ status: "error", title: "请重启桌面端后再打开链接" })
      return
    }
    try {
      const result = await window.desktop.openWebLink(url)
      if (!result.ok) showToast({ status: "error", title: result.error.message })
    } catch {
      showToast({ status: "error", title: "无法打开链接" })
    }
  }

  const contact = parseContactLink(url)
  const task = parseTaskLink(url)
  const resource = documentCardPresentation({ format, source, url, description })
  const displayTitle = cardDisplayTitle(title, url)
  const fields = new Map(
    description.split("\n").flatMap((line) => {
      const match = /^(姓名|昵称|邮箱|手机号|手机|电话|状态|优先级)[:：]\s*(.*)$/.exec(line.trim())
      return match ? [[match[1], match[2].trim()] as const] : []
    }),
  )
  const taskStatus = fields.get("状态")
  const taskPriority = fields.get("优先级")
  const summary =
    contact?.type === "user"
      ? fields.get("邮箱") ||
        fields.get("手机号") ||
        fields.get("手机") ||
        fields.get("电话") ||
        fields.get("昵称") ||
        fields.get("姓名") ||
        description
      : contact?.type === "app" && !description.trim()
        ? "暂无说明"
        : description

  async function openTask(projectId: string, taskId: string) {
    try {
      const result = await window.desktop!.taskWindows.open({
        targetId,
        projectId,
        taskId,
        cardSource: cardSource ?? undefined,
      })
      if (!result.ok) throw new Error(result.error.message)
    } catch (reason) {
      showToast({
        status: "error",
        title: reason instanceof Error ? reason.message : "打开任务窗口失败",
      })
    }
  }

  return (
    <button
      type="button"
      disabled={!url}
      className={
        resource
          ? "block w-72 max-w-full cursor-pointer rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          : contact || task
            ? "flex w-80 max-w-full cursor-pointer items-center gap-3 overflow-hidden text-left"
            : "grid w-80 max-w-full cursor-pointer gap-2 text-left"
      }
      onClick={() => {
        const document = parseDocumentLink(url)
        if (document) {
          openDocument(targetId, document)
          return
        }
        if (onOpenProject) return onOpenProject()
        if (task) {
          void openTask(task.projectId, task.taskId)
          return
        }
        if (contact)
          window.dispatchEvent(
            new CustomEvent(openContactEvent, { detail: { targetId, target: contact } }),
          )
        else if (!url.startsWith("jiying:")) void openLink()
        else showToast({ status: "error", title: "卡片链接格式不正确" })
      }}
    >
      {resource ? (
        <ResourceCardContent title={title} presentation={resource} />
      ) : contact || task ? (
        <>
          <HugeiconsIcon
            icon={task ? CalendarCheckIcon : ContactIcon}
            className="size-7 shrink-0 text-foreground"
            strokeWidth={1.5}
            aria-hidden
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{displayTitle}</span>
            {task && (taskStatus || taskPriority) ? (
              <span className="flex items-center text-xs text-muted-foreground">
                {taskStatus && <span className="truncate">{taskStatus}</span>}
                {taskStatus && taskPriority && (
                  <HugeiconsIcon
                    icon={DotIcon}
                    className="size-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden
                  />
                )}
                {taskPriority && <span className="truncate">{taskPriority}</span>}
              </span>
            ) : (
              <span className="block truncate text-xs text-muted-foreground" title={summary}>
                {summary}
              </span>
            )}
          </span>
        </>
      ) : (
        <>
          <span className="font-medium">{displayTitle}</span>
          <span className="line-clamp-3 break-all whitespace-pre-wrap text-muted-foreground">
            {description}
          </span>
        </>
      )}
    </button>
  )
}

export function ChoiceBody({
  body,
  messageId,
  choice,
  showResponseCounts,
  onRespond,
}: {
  body: Extract<DesktopMessageBody, { type: "choice" }>
  messageId?: string
  choice?: DesktopMessageChoiceState
  showResponseCounts: boolean
  onRespond?: (optionIds: string[]) => Promise<void>
}) {
  const { showToast } = useAnimatedToast()
  const generatedId = useId()
  const [draftOptionIds, setDraftOptionIds] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const answered = Boolean(choice?.myOptionIds.length)
  const selectedOptionIds = answered ? (choice?.myOptionIds ?? []) : draftOptionIds
  const canRespond = Boolean(messageId && onRespond)
  const countsByOptionId = new Map(
    choice?.options.map((option) => [option.id, option.responseCount]) ?? [],
  )

  function toggleMultipleOption(optionId: string, checked: boolean) {
    setDraftOptionIds((current) =>
      checked
        ? body.options
            .map((option) => option.id)
            .filter((id) => id === optionId || current.includes(id))
        : current.filter((id) => id !== optionId),
    )
  }

  async function submitResponse() {
    if (!onRespond || answered || selectedOptionIds.length === 0) return
    setSubmitting(true)
    try {
      await onRespond(selectedOptionIds)
    } catch (error) {
      showToast({
        status: "error",
        title: error instanceof Error ? error.message : "提交选择失败",
      })
    } finally {
      setSubmitting(false)
    }
  }

  const optionRows = body.options.map((option) => {
    const id = `${messageId ?? generatedId}-${option.id}`
    const selected = selectedOptionIds.includes(option.id)
    return (
      <ChoiceOptionRow
        key={option.id}
        htmlFor={id}
        label={option.label}
        count={countsByOptionId.get(option.id) ?? 0}
        disabled={!canRespond || answered || submitting}
        selected={selected}
        showResponseCount={showResponseCounts}
        control={
          body.selection === "single" ? (
            <RadioGroupItem
              aria-label={option.label}
              className="data-[state=checked]:border-xgui-brand! data-[state=checked]:bg-xgui-brand! dark:data-[state=checked]:bg-xgui-brand!"
              id={id}
              value={option.id}
            />
          ) : (
            <Checkbox
              aria-label={option.label}
              checked={selected}
              className="data-checked:border-xgui-brand! data-checked:bg-xgui-brand! data-checked:text-primary-foreground! data-[state=checked]:border-xgui-brand! data-[state=checked]:bg-xgui-brand! data-[state=checked]:text-primary-foreground! aria-checked:border-xgui-brand! aria-checked:bg-xgui-brand! aria-checked:text-primary-foreground! dark:data-checked:bg-xgui-brand! dark:data-[state=checked]:bg-xgui-brand! dark:aria-checked:bg-xgui-brand!"
              disabled={!canRespond || answered || submitting}
              iconStrokeWidth={3}
              id={id}
              onCheckedChange={(checked) => toggleMultipleOption(option.id, checked === true)}
            />
          )
        }
      />
    )
  })

  return (
    <div className="w-120 max-w-full">
      <div className="mb-3">
        {body.contentType === "markdown" ? (
          <MarkdownBody content={body.content} />
        ) : (
          <TextBody content={body.content} />
        )}
      </div>
      {body.selection === "single" ? (
        <RadioGroup
          className="gap-2"
          disabled={!canRespond || answered || submitting}
          onValueChange={(value) => setDraftOptionIds([value])}
          value={selectedOptionIds[0] ?? ""}
        >
          {optionRows}
        </RadioGroup>
      ) : (
        <div className="grid gap-2">{optionRows}</div>
      )}
      {!answered && canRespond && (
        <div className="mt-3 border-t border-foreground/10 pt-3">
          <Button
            className="w-full bg-xgui-brand text-background hover:bg-xgui-brand-4 hover:text-background active:bg-xgui-brand-5"
            disabled={!canRespond || submitting || selectedOptionIds.length === 0}
            onClick={() => void submitResponse()}
            size="sm"
            type="button"
          >
            {submitting && (
              <HugeiconsIcon icon={Loading03Icon} className="size-4 animate-spin" aria-hidden />
            )}
            提交
          </Button>
        </div>
      )}
    </div>
  )
}

function ChoiceOptionRow({
  control,
  count,
  disabled,
  htmlFor,
  label,
  selected,
  showResponseCount,
}: {
  control: ReactNode
  count: number
  disabled: boolean
  htmlFor: string
  label: string
  selected: boolean
  showResponseCount: boolean
}) {
  return (
    <label
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-md border border-foreground/10 px-3 py-2 transition-colors",
        !disabled && "hover:border-xgui-brand/70 hover:bg-xgui-brand/20",
        selected && "border-xgui-brand/50 bg-xgui-brand/10",
      )}
      htmlFor={htmlFor}
    >
      {control}
      <span className="min-w-0 flex-1 wrap-break-word">{label}</span>
      {showResponseCount && (
        <Badge className="shrink-0 tabular-nums" variant="secondary">
          {count}
        </Badge>
      )}
    </label>
  )
}
