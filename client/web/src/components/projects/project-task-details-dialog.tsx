import * as React from "react"
import {
  ArrowLeft,
  Ellipsis,
  Eye,
  Pencil,
  Send,
  Trash,
} from "@/components/icons"
import { toast } from "sonner"
import { ProjectTaskActivityFeed } from "@/components/projects/project-task-activity-feed"
import {
  SendCardDialog,
  StandaloneEntityCardDialog,
} from "@/components/conversation/send-card-dialog"
import { MessageMarkdown } from "@/components/message-markdown"
import type { ProjectTask } from "@/features/tasks/task-types"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { ClientProjectMember } from "@/lib/project-data-api"
import {
  useOptionalClientData,
  type ClientDataContextValue,
} from "@/lib/client-data-context"
import {
  hydrateClientProjectMembers,
  listAllClientProjectMembers,
} from "@/lib/project-members"
import {
  deleteClientProjectTask,
  getClientProjectTask,
  listClientProjectTasks,
  type UpdateClientProjectTaskInput,
  updateClientProjectTask,
} from "@/lib/project-task-data-api"
import { TaskField, TaskProperties } from "@/features/tasks/task-properties"
import {
  type TaskEditForm,
  type NormalizedTaskEditForm,
  createTaskEditForm,
  normalizeTaskEditForm,
  getTaskEditValidationError,
  mergeTaskEditFields,
  taskEditFormsEqual,
} from "@/features/tasks/task-edit-form"

const emptyTaskDetailsUsersById: ClientDataContextValue["usersById"] = {}

export function ProjectTaskDetailsDialog({
  embedded = false,
  onDeleted,
  onOpenChange,
  onUpdated,
  open,
  task,
}: {
  embedded?: boolean
  onDeleted?: (taskId: string) => void
  onOpenChange: (open: boolean) => void
  onUpdated?: () => Promise<void>
  open: boolean
  task: ProjectTask
}) {
  const clientData = useOptionalClientData()
  const ensureUsers = clientData?.ensureUsers
  const usersById = clientData?.usersById ?? emptyTaskDetailsUsersById
  const initialForm = createTaskEditForm(task)
  const [baseline, setBaseline] = React.useState<NormalizedTaskEditForm>(() =>
    normalizeTaskEditForm(initialForm)
  )
  const [storedDetails, setDetails] = React.useState(task)
  const details = React.useMemo(
    () => hydrateTaskDetailsUser(storedDetails, usersById),
    [storedDetails, usersById]
  )
  const [descriptionEditing, setDescriptionEditing] = React.useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)
  const [error, setError] = React.useState("")
  const [form, setForm] = React.useState<TaskEditForm>(initialForm)
  const [loading, setLoading] = React.useState(true)
  const [labelOptions, setLabelOptions] = React.useState<string[]>([])
  const [labelsError, setLabelsError] = React.useState("")
  const [labelsLoading, setLabelsLoading] = React.useState(true)
  const [storedMembers, setMembers] = React.useState<ClientProjectMember[]>([])
  const members = React.useMemo(
    () => hydrateClientProjectMembers(storedMembers, usersById),
    [storedMembers, usersById]
  )
  const [membersError, setMembersError] = React.useState("")
  const [membersLoading, setMembersLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [sendDialogOpen, setSendDialogOpen] = React.useState(false)
  const [titleDraft, setTitleDraft] = React.useState(task.title)
  const [titleEditing, setTitleEditing] = React.useState(false)
  const [titleSaving, setTitleSaving] = React.useState(false)
  const assigneeComboboxPortal = React.useRef<HTMLDivElement | null>(null)
  const savingRef = React.useRef(false)
  const assigneeNames = React.useMemo(
    () =>
      Object.fromEntries(
        members.map((member) => [member.id, member.displayName])
      ),
    [members]
  )

  React.useEffect(() => {
    if (!open) {
      return
    }

    let active = true
    void getClientProjectTask(task.projectId, task.id)
      .then(async (nextDetails) => {
        if (ensureUsers) {
          await ensureUsers([
            nextDetails.creator.id,
            ...(nextDetails.assignee ? [nextDetails.assignee.id] : []),
          ])
        }
        if (!active) {
          return
        }
        const loadedForm = createTaskEditForm(nextDetails)
        setBaseline(normalizeTaskEditForm(loadedForm))
        setDetails(nextDetails)
        setDescriptionEditing(false)
        setForm(loadedForm)
        setTitleDraft(nextDetails.title)
        setTitleEditing(false)
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(
            loadError instanceof Error ? loadError.message : "加载任务详情失败"
          )
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })

    void listAllClientProjectMembers(task.projectId)
      .then(async (nextMembers) => {
        if (ensureUsers) {
          await ensureUsers(nextMembers.map((member) => member.id))
        }
        return nextMembers
      })
      .then((nextMembers) => {
        if (active) {
          setMembers(nextMembers.filter((member) => member.status === "active"))
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setMembersError(
            loadError instanceof Error ? loadError.message : "加载项目成员失败"
          )
        }
      })
      .finally(() => {
        if (active) {
          setMembersLoading(false)
        }
      })

    void listAllProjectTaskLabels(task.projectId, task.id)
      .then((nextLabels) => {
        if (active) {
          setLabelOptions(nextLabels)
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setLabelsError(
            loadError instanceof Error ? loadError.message : "加载候选标签失败"
          )
        }
      })
      .finally(() => {
        if (active) {
          setLabelsLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [ensureUsers, open, task.id, task.projectId])

  const normalizedForm = normalizeTaskEditForm(form)
  const validationError = getTaskEditValidationError(normalizedForm)
  const descriptionDirty = form.description !== baseline.description
  const fallbackAssignee = createFallbackProjectMember(details)
  const memberOptions =
    fallbackAssignee &&
    !members.some((member) => member.id === fallbackAssignee.id)
      ? [fallbackAssignee, ...members]
      : members
  const selectedAssignee = memberOptions.find(
    (member) => member.id === form.assigneeUserId
  )
  const card = {
    entityId: details.id,
    entityType: "task",
    type: "entity_card",
  } as const

  function updateForm<K extends keyof TaskEditForm>(
    field: K,
    value: TaskEditForm[K]
  ) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  function saveImmediateField<K extends keyof TaskEditForm>(
    field: K,
    value: TaskEditForm[K],
    input: UpdateClientProjectTaskInput,
    successMessage: string
  ) {
    if (savingRef.current || titleSaving || deleting) return
    const nextForm = { ...form, [field]: value }
    const nextNormalized = normalizeTaskEditForm(nextForm)
    const validationMessage = getTaskEditValidationError(nextNormalized)
    if (validationMessage) {
      toast.error(validationMessage)
      return
    }
    setForm(nextForm)
    const comparison = {
      ...baseline,
      [field]: nextNormalized[field],
    }
    if (taskEditFormsEqual(comparison, baseline)) return
    void persistTaskFields(input, [field], successMessage, form)
  }

  async function persistTaskFields(
    input: UpdateClientProjectTaskInput,
    fields: Array<keyof TaskEditForm>,
    successMessage: string,
    previousForm = form
  ) {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    const toastId = toast.loading("正在保存修改")
    try {
      const updatedTask = await updateClientProjectTask(
        task.projectId,
        task.id,
        input
      )
      const updatedForm = createTaskEditForm(updatedTask)
      const updatedNormalized = normalizeTaskEditForm(updatedForm)
      setBaseline((current) =>
        mergeTaskEditFields(current, updatedNormalized, fields)
      )
      setDetails(updatedTask)
      setError("")
      setForm((current) => mergeTaskEditFields(current, updatedForm, fields))
      toast.success(successMessage, { id: toastId })
      await onUpdated?.()
    } catch (saveError) {
      setForm((current) => mergeTaskEditFields(current, previousForm, fields))
      toast.error(
        saveError instanceof Error ? saveError.message : "保存任务失败",
        { id: toastId }
      )
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    if (saving || titleSaving || deleting) {
      return
    }
    if (!nextOpen) {
      const resetForm = createTaskEditForm(details)
      setBaseline(normalizeTaskEditForm(resetForm))
      setDescriptionEditing(false)
      setDeleteDialogOpen(false)
      setError("")
      setForm(resetForm)
      setLoading(true)
      setLabelOptions([])
      setLabelsError("")
      setLabelsLoading(true)
      setMembers([])
      setMembersError("")
      setMembersLoading(true)
      setSendDialogOpen(false)
      setTitleDraft(details.title)
      setTitleEditing(false)
    }
    onOpenChange(nextOpen)
  }

  function saveDescription() {
    if (!descriptionDirty || savingRef.current) return
    void persistTaskFields(
      { description: form.description },
      ["description"],
      "详细内容已保存"
    )
  }

  async function saveTitle() {
    if (titleSaving) return
    const nextTitle = titleDraft.trim()
    if (!nextTitle) {
      toast.error("任务标题不能为空")
      setTitleDraft(form.title)
      setTitleEditing(false)
      return
    }
    if (Array.from(nextTitle).length > 240) {
      toast.error("标题长度不能超过 240 个字符")
      return
    }
    if (nextTitle === baseline.title) {
      setTitleDraft(baseline.title)
      setForm((current) => ({ ...current, title: baseline.title }))
      setTitleEditing(false)
      return
    }

    setTitleSaving(true)
    const toastId = toast.loading("正在修改任务标题")
    try {
      const updatedTask = await updateClientProjectTask(
        task.projectId,
        task.id,
        { title: nextTitle }
      )
      const savedTitle = updatedTask.title.trim()
      setBaseline((current) => ({ ...current, title: savedTitle }))
      setDetails(updatedTask)
      setForm((current) => ({ ...current, title: savedTitle }))
      setTitleDraft(savedTitle)
      setTitleEditing(false)
      toast.success("任务标题已修改", { id: toastId })
      await onUpdated?.()
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : "修改任务标题失败",
        { id: toastId }
      )
    } finally {
      setTitleSaving(false)
    }
  }

  async function handleDelete() {
    if (deleting) {
      return
    }

    setDeleting(true)
    let deletedTaskId: string
    try {
      deletedTaskId = await deleteClientProjectTask(task.projectId, task.id)
    } catch (deleteError) {
      toast.error(
        deleteError instanceof Error ? deleteError.message : "删除任务失败"
      )
      setDeleting(false)
      return
    }

    setDeleting(false)
    toast.success("任务已删除")
    setDeleteDialogOpen(false)
    onOpenChange(false)
    onDeleted?.(deletedTaskId)
  }

  return (
    <Dialog
      modal={!embedded}
      onOpenChange={(nextOpen) => {
        if (!embedded) handleOpenChange(nextOpen)
      }}
      open={open}
    >
      <DialogContent
        className={
          embedded
            ? "h-full w-full flex-1 content-start gap-5 overflow-y-auto bg-background p-4 sm:p-6"
            : "max-h-[85vh] gap-5 overflow-y-auto sm:max-w-5xl"
        }
        embedded={embedded}
        onPointerDownOutside={(event) => event.preventDefault()}
        showCloseButton={!embedded}
      >
        <DialogHeader
          className={
            embedded
              ? "-mx-4 -mt-4 grid! h-14 shrink-0 items-center border-b px-4 sm:-mx-6 sm:-mt-6 sm:px-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-6"
              : undefined
          }
        >
          <DialogTitle className="flex min-w-0 items-center gap-2">
            {embedded && (
              <Button
                aria-label="返回任务列表"
                className="md:hidden"
                onClick={() => handleOpenChange(false)}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <ArrowLeft />
              </Button>
            )}
            {titleEditing ? (
              <Input
                aria-label="编辑任务标题"
                autoFocus
                className="h-9 min-w-0 flex-1 text-base font-medium"
                disabled={loading || deleting}
                maxLength={240}
                onBlur={() => void saveTitle()}
                onChange={(event) => setTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault()
                    event.currentTarget.blur()
                  }
                  if (event.key === "Escape") {
                    event.preventDefault()
                    setTitleDraft(form.title)
                    setTitleEditing(false)
                  }
                }}
                value={titleDraft}
              />
            ) : (
              <button
                className="w-fit max-w-full min-w-0 truncate py-1.5 text-left hover:bg-muted disabled:pointer-events-none disabled:opacity-60"
                disabled={loading || saving || titleSaving || deleting}
                onClick={() => setTitleEditing(true)}
                title="点击修改任务标题"
                type="button"
              >
                {form.title}
              </button>
            )}
            {(loading || titleSaving) && <Spinner />}
          </DialogTitle>
          <div className="flex justify-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label="更多任务操作"
                  disabled={
                    loading || saving || titleEditing || titleSaving || deleting
                  }
                  size="icon-sm"
                  title="更多任务操作"
                  type="button"
                  variant="ghost"
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  disabled={descriptionDirty || Boolean(error)}
                  onSelect={() => {
                    requestAnimationFrame(() => setSendDialogOpen(true))
                  }}
                >
                  <Send />
                  发送到对话
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => setDeleteDialogOpen(true)}
                  variant="destructive"
                >
                  <Trash />
                  删除任务
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <DialogDescription className="sr-only">
            查看并修改任务详情。
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5">
          <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
            <div className="grid min-w-0 content-start gap-5">
              <TaskField
                action={
                  <div className="flex shrink-0 items-center gap-2">
                    {descriptionDirty && (
                      <Button
                        disabled={saving || Boolean(validationError)}
                        onClick={saveDescription}
                        size="xs"
                        type="button"
                      >
                        {saving && <Spinner />}
                        保存
                      </Button>
                    )}
                    <ToggleGroup
                      aria-label="详细内容显示模式"
                      className="shrink-0"
                      disabled={loading || saving}
                      onValueChange={(value) => {
                        if (value) {
                          setDescriptionEditing(value === "source")
                        }
                      }}
                      spacing={0}
                      type="single"
                      value={descriptionEditing ? "source" : "preview"}
                      variant="outline"
                    >
                      <ToggleGroupItem
                        aria-label="显示渲染结果"
                        className="h-6 min-w-0 px-2 data-[state=off]:text-muted-foreground"
                        title="预览"
                        value="preview"
                      >
                        <Eye className="size-3.5" />
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        aria-label="显示 Markdown 原文"
                        className="h-6 min-w-0 px-2 data-[state=off]:text-muted-foreground"
                        title="编辑原文"
                        value="source"
                      >
                        <Pencil className="size-3.5" />
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                }
                htmlFor={
                  descriptionEditing ? "task-details-description" : undefined
                }
                label="详细内容"
              >
                {descriptionEditing ? (
                  <Textarea
                    autoFocus
                    className="field-sizing-fixed h-[60vh] max-h-[60vh] min-h-[60vh] resize-none font-mono!"
                    disabled={loading || saving}
                    id="task-details-description"
                    onChange={(event) =>
                      updateForm("description", event.target.value)
                    }
                    placeholder="支持 Markdown"
                    value={form.description}
                  />
                ) : (
                  <div
                    className="rounded-md border border-input bg-transparent text-sm shadow-xs dark:bg-input/30"
                    data-slot="task-description-preview"
                  >
                    <div className="px-2.5 py-2 contain-content">
                      {form.description.trim() ? (
                        <MessageMarkdown content={form.description} />
                      ) : (
                        <span className="text-muted-foreground">
                          暂无详细内容
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </TaskField>

              <ProjectTaskActivityFeed
                assigneeNames={assigneeNames}
                disabled={loading || saving || deleting}
                projectId={task.projectId}
                revision={details.updatedAt}
                taskId={task.id}
              />
            </div>

            <TaskProperties
              form={form}
              details={details}
              loading={loading}
              saving={saving}
              labelsLoading={labelsLoading}
              labelOptions={labelOptions}
              labelsError={labelsError}
              assigneeComboboxPortal={assigneeComboboxPortal}
              membersLoading={membersLoading}
              membersError={membersError}
              memberOptions={memberOptions}
              selectedAssignee={selectedAssignee}
              validationError={validationError}
              error={error}
              saveImmediateField={saveImmediateField}
            />
          </div>
        </div>
        <div
          className="absolute top-0 left-0 size-0"
          ref={assigneeComboboxPortal}
        />
      </DialogContent>
      {embedded ? (
        <StandaloneEntityCardDialog
          card={card}
          onOpenChange={setSendDialogOpen}
          open={sendDialogOpen}
        />
      ) : (
        <SendCardDialog
          card={card}
          onOpenChange={setSendDialogOpen}
          open={sendDialogOpen}
        />
      )}
      <AlertDialog
        onOpenChange={(nextOpen) => {
          if (!deleting) {
            setDeleteDialogOpen(nextOpen)
          }
        }}
        open={deleteDialogOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除任务</AlertDialogTitle>
            <AlertDialogDescription>
              {`确定删除“${details.title}”吗？此操作无法撤销。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault()
                void handleDelete()
              }}
              variant="destructive"
            >
              {deleting && <Spinner />}
              删除任务
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  )
}

function createFallbackProjectMember(
  task: ProjectTask
): ClientProjectMember | null {
  if (!task.assignee) {
    return null
  }
  return {
    avatar: task.assignee.avatar,
    displayName: task.assignee.nickname || task.assignee.name,
    email: "",
    id: task.assignee.id,
    name: task.assignee.name,
    nickname: task.assignee.nickname,
    role: "member",
    sourceGroupIds: [],
    status: "active",
  }
}

function hydrateTaskDetailsUser(
  task: ProjectTask,
  usersById: ClientDataContextValue["usersById"]
) {
  const creator = usersById[task.creator.id]
  const assignee = task.assignee ? usersById[task.assignee.id] : undefined
  return {
    ...task,
    creator: creator
      ? {
          avatar: creator.avatar,
          id: creator.id,
          name: creator.name,
          nickname: creator.nickname,
        }
      : task.creator,
    assignee: assignee
      ? {
          avatar: assignee.avatar,
          id: assignee.id,
          name: assignee.name,
          nickname: assignee.nickname,
        }
      : task.assignee,
  }
}

async function listAllProjectTaskLabels(
  projectId: string,
  excludedTaskId: string
) {
  const labels = new Map<string, string>()
  const seenCursors = new Set<string>()
  let cursor: string | undefined

  do {
    const page = await listClientProjectTasks(projectId, {
      cursor,
      limit: 100,
    })
    for (const projectTask of page.tasks) {
      if (projectTask.id === excludedTaskId) {
        continue
      }
      for (const label of projectTask.labels) {
        const key = label.toLocaleLowerCase()
        if (!labels.has(key)) {
          labels.set(key, label)
        }
      }
    }
    if (!page.nextCursor || seenCursors.has(page.nextCursor)) {
      break
    }
    seenCursors.add(page.nextCursor)
    cursor = page.nextCursor
  } while (cursor)

  return Array.from(labels.values()).sort((left, right) =>
    left.localeCompare(right, "zh-CN")
  )
}
