import type {
  ProjectTask,
  ProjectTaskPriority,
  ProjectTaskReminderInput,
  ProjectTaskStatus,
} from "@/features/tasks/task-types"

export type TaskEditForm = {
  assigneeUserId: string
  description: string
  dueDate: string
  labels: string[]
  priority: ProjectTaskPriority
  reminder: ProjectTaskReminderInput | null
  startDate: string
  status: ProjectTaskStatus
  title: string
}

export type NormalizedTaskEditForm = {
  assigneeUserId: string | null
  description: string
  dueDate: string | null
  labels: string[]
  priority: ProjectTaskPriority
  reminder: ProjectTaskReminderInput | null
  startDate: string | null
  status: ProjectTaskStatus
  title: string
}

export function createTaskEditForm(task: ProjectTask): TaskEditForm {
  return {
    assigneeUserId: task.assignee?.id ?? "",
    description: task.description,
    dueDate: task.dueDate ?? "",
    labels: [...task.labels],
    priority: task.priority,
    reminder: toReminderInput(task.reminder),
    startDate: task.startDate ?? "",
    status: task.status,
    title: task.title,
  }
}

export function normalizeTaskEditForm(
  form: TaskEditForm
): NormalizedTaskEditForm {
  return {
    assigneeUserId: form.assigneeUserId || null,
    description: form.description,
    dueDate: form.dueDate || null,
    labels: normalizeLabels(form.labels),
    priority: form.priority,
    reminder: normalizeReminderInput(form.reminder),
    startDate: form.startDate || null,
    status: form.status,
    title: form.title.trim(),
  }
}

export function normalizeLabels(values: string[]) {
  const labels: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const label = value.trim()
    const key = label.toLocaleLowerCase()
    if (label && !seen.has(key)) {
      seen.add(key)
      labels.push(label)
    }
  }
  return labels
}

export function getTaskEditValidationError(form: NormalizedTaskEditForm) {
  const titleLength = Array.from(form.title).length
  if (titleLength < 1 || titleLength > 240) {
    return "标题长度必须为 1 到 240 个字符"
  }
  if (form.startDate && form.dueDate && form.startDate > form.dueDate) {
    return "开始日期不能晚于截止日期"
  }
  if (form.labels.length > 20) {
    return "标签不能超过 20 个"
  }
  if (form.labels.some((label) => Array.from(label).length > 32)) {
    return "每个标签不能超过 32 个字符"
  }
  return ""
}

export function mergeTaskEditFields<
  T extends TaskEditForm | NormalizedTaskEditForm,
>(current: T, source: T, fields: Array<keyof TaskEditForm>): T {
  const values = Object.fromEntries(
    fields.map((field) => [field, source[field]])
  )
  return { ...current, ...values }
}

export function taskEditFormsEqual(
  left: NormalizedTaskEditForm,
  right: NormalizedTaskEditForm
) {
  return (
    left.assigneeUserId === right.assigneeUserId &&
    left.description === right.description &&
    left.dueDate === right.dueDate &&
    left.priority === right.priority &&
    reminderInputsEqual(left.reminder, right.reminder) &&
    left.startDate === right.startDate &&
    left.status === right.status &&
    left.title === right.title &&
    left.labels.length === right.labels.length &&
    left.labels.every((label, index) => label === right.labels[index])
  )
}

export function toReminderInput(
  reminder: ProjectTask["reminder"] | undefined
): ProjectTaskReminderInput | null {
  if (!reminder) {
    return null
  }
  if (reminder.mode === "once") {
    return {
      at: reminder.at,
      mode: "once",
      timezone: reminder.timezone,
    }
  }
  return normalizeReminderInput(reminder)
}

function normalizeReminderInput(
  reminder: ProjectTaskReminderInput | null
): ProjectTaskReminderInput | null {
  if (!reminder) {
    return null
  }
  if (reminder.mode === "once") {
    return { at: reminder.at, mode: "once", timezone: reminder.timezone }
  }
  if (reminder.frequency === "weekly") {
    return {
      frequency: "weekly",
      mode: "recurring",
      time: reminder.time,
      timezone: reminder.timezone,
      weekdays: [...(reminder.weekdays ?? [])].sort((a, b) => a - b),
    }
  }
  if (reminder.frequency === "monthly") {
    return {
      dayOfMonth: reminder.dayOfMonth,
      frequency: "monthly",
      mode: "recurring",
      time: reminder.time,
      timezone: reminder.timezone,
    }
  }
  return {
    frequency: "daily",
    mode: "recurring",
    time: reminder.time,
    timezone: reminder.timezone,
  }
}

export function reminderInputsEqual(
  left: ProjectTaskReminderInput | null,
  right: ProjectTaskReminderInput | null
) {
  return (
    JSON.stringify(normalizeReminderInput(left)) ===
    JSON.stringify(normalizeReminderInput(right))
  )
}
