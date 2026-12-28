import * as React from "react"
import {
  ChevronsDown,
  ChevronsUp,
  Circle,
  CircleCheckBig,
  CircleDot,
  CircleX,
  Equal,
} from "@/components/icons"
import { ProjectMemberCombobox } from "@/components/projects/project-member-combobox"
import { ProjectTaskDatePicker } from "@/components/projects/project-task-date-picker"
import { ProjectTaskLabelsCombobox } from "@/components/projects/project-task-labels-combobox"
import { ProjectTaskReminderField } from "@/components/projects/project-task-reminder-field"
import type {
  ProjectTask,
  ProjectTaskPriority,
  ProjectTaskStatus,
} from "@/features/tasks/task-types"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { ClientProjectMember } from "@/lib/project-data-api"
import { type UpdateClientProjectTaskInput } from "@/lib/project-task-data-api"
import {
  type TaskEditForm,
  normalizeLabels,
  reminderInputsEqual,
  toReminderInput,
} from "./task-edit-form"

export function TaskProperties({
  form,
  details,
  loading,
  saving,
  labelsLoading,
  labelOptions,
  labelsError,
  assigneeComboboxPortal,
  membersLoading,
  membersError,
  memberOptions,
  selectedAssignee,
  validationError,
  error,
  saveImmediateField,
}: {
  form: TaskEditForm
  details: ProjectTask
  loading: boolean
  saving: boolean
  labelsLoading: boolean
  labelOptions: string[]
  labelsError: string
  assigneeComboboxPortal: React.RefObject<HTMLDivElement | null>
  membersLoading: boolean
  membersError: string
  memberOptions: ClientProjectMember[]
  selectedAssignee: ClientProjectMember | undefined
  validationError: string
  error: string
  saveImmediateField: <K extends keyof TaskEditForm>(
    field: K,
    value: TaskEditForm[K],
    input: UpdateClientProjectTaskInput,
    successMessage: string
  ) => void
}) {
  return (
    <div className="grid min-w-0 content-start gap-5">
      <div className="grid gap-4">
        <TaskField label="标签">
          <ProjectTaskLabelsCombobox
            disabled={loading || saving}
            loading={labelsLoading}
            onValueChange={(labels) =>
              saveImmediateField(
                "labels",
                labels,
                { labels: normalizeLabels(labels) },
                "任务标签已更新"
              )
            }
            options={labelOptions}
            portalContainer={assigneeComboboxPortal}
            value={form.labels}
          />
          {labelsError && (
            <p className="text-xs text-destructive">{labelsError}</p>
          )}
        </TaskField>

        <TaskField label="状态">
          <Select
            disabled={loading || saving}
            onValueChange={(value) => {
              const status = value as ProjectTaskStatus
              saveImmediateField("status", status, { status }, "任务状态已更新")
            }}
            value={form.status}
          >
            <SelectTrigger aria-label="任务状态" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todo">
                <Circle className="text-amber-600" />
                待办
              </SelectItem>
              <SelectItem value="in_progress">
                <CircleDot className="text-sky-600" />
                进行中
              </SelectItem>
              <SelectItem value="done">
                <CircleCheckBig className="text-emerald-600" />
                已完成
              </SelectItem>
              <SelectItem value="canceled">
                <CircleX className="text-stone-500" />
                已取消
              </SelectItem>
            </SelectContent>
          </Select>
        </TaskField>

        <TaskField label="创建人">
          <DisabledUserInput user={details.creator} />
        </TaskField>

        <TaskField label="优先级">
          <Select
            disabled={loading || saving}
            onValueChange={(value) => {
              const priority = Number(value) as ProjectTaskPriority
              saveImmediateField(
                "priority",
                priority,
                { priority },
                "任务优先级已更新"
              )
            }}
            value={String(form.priority)}
          >
            <SelectTrigger aria-label="任务优先级" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="3">
                <ChevronsUp className="text-rose-600" />高
              </SelectItem>
              <SelectItem value="2">
                <Equal className="text-amber-600" />中
              </SelectItem>
              <SelectItem value="1">
                <ChevronsDown className="text-muted-foreground" />低
              </SelectItem>
            </SelectContent>
          </Select>
        </TaskField>
      </div>

      <div className="grid gap-4">
        <TaskField label="负责人">
          <ProjectMemberCombobox
            disabled={loading || saving || membersLoading}
            loading={membersLoading}
            members={memberOptions}
            onValueChange={(member: ClientProjectMember | null) => {
              const assigneeUserId = member?.id ?? ""
              saveImmediateField(
                "assigneeUserId",
                assigneeUserId,
                { assigneeUserId: assigneeUserId || null },
                "任务负责人已更新"
              )
            }}
            portalContainer={assigneeComboboxPortal}
            showEmptyEmail={false}
            value={selectedAssignee ?? null}
          />
          {membersError && (
            <p className="text-xs text-destructive">{membersError}</p>
          )}
        </TaskField>
      </div>

      <div className="grid gap-4">
        <TaskField label="开始日期">
          <ProjectTaskDatePicker
            disabled={loading || saving}
            label="开始日期"
            maximum={form.dueDate || undefined}
            onValueChange={(value) =>
              saveImmediateField(
                "startDate",
                value,
                { startDate: value || null },
                "任务开始日期已更新"
              )
            }
            value={form.startDate}
          />
        </TaskField>
        <TaskField label="截止日期">
          <ProjectTaskDatePicker
            disabled={loading || saving}
            label="截止日期"
            minimum={form.startDate || undefined}
            onValueChange={(value) =>
              saveImmediateField(
                "dueDate",
                value,
                { dueDate: value || null },
                "任务截止日期已更新"
              )
            }
            value={form.dueDate}
          />
        </TaskField>
        <TaskField label="提醒时间">
          <ProjectTaskReminderField
            disabled={loading || saving}
            onValueChange={(value) =>
              saveImmediateField(
                "reminder",
                value,
                { reminder: value },
                "任务提醒已更新"
              )
            }
            state={
              details.status === form.status &&
              reminderInputsEqual(
                form.reminder,
                toReminderInput(details.reminder)
              )
                ? details.reminder?.state
                : undefined
            }
            status={form.status}
            value={form.reminder}
          />
        </TaskField>
      </div>

      {(validationError || error) && (
        <p className="text-xs text-destructive">{validationError || error}</p>
      )}
    </div>
  )
}
export function TaskField({
  action,
  children,
  htmlFor,
  label,
}: {
  action?: React.ReactNode
  children: React.ReactNode
  htmlFor?: string
  label: string
}) {
  return (
    <div className="grid content-start gap-2">
      {action ? (
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={htmlFor}>{label}</Label>
          {action}
        </div>
      ) : (
        <Label htmlFor={htmlFor}>{label}</Label>
      )}
      {children}
    </div>
  )
}

function DisabledUserInput({ user }: { user: ProjectTask["creator"] }) {
  const displayName = user.nickname || user.name
  const initial = Array.from(displayName.trim())[0]?.toUpperCase() ?? "?"

  return (
    <InputGroup>
      <InputGroupAddon align="inline-start">
        <Avatar className="size-5 rounded-sm after:rounded-sm">
          {user.avatar && (
            <AvatarImage
              alt={displayName}
              className="rounded-sm"
              src={user.avatar}
            />
          )}
          <AvatarFallback className="rounded-sm text-[10px]">
            {initial}
          </AvatarFallback>
        </Avatar>
      </InputGroupAddon>
      <InputGroupInput aria-label="创建人" disabled value={displayName} />
    </InputGroup>
  )
}
