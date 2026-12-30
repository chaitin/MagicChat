export function formatActivityTime(activityAt: string | null, now = new Date()) {
  return createActivityTimeFormatter(now)(activityAt)
}

// 每次列表计算共享一个格式器。跨日行不需要 Intl，下一次刷新仍会采用当前系统时区。
export function createActivityTimeFormatter(now: Date) {
  let clock: Intl.DateTimeFormat | undefined
  return (activityAt: string | null) => {
    if (!activityAt) return ""
    const date = new Date(activityAt)
    if (Number.isNaN(date.getTime())) return ""
    if (!isSameLocalDay(date, now)) {
      return `${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`
    }
    clock ??= new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      hour12: false,
      minute: "2-digit",
    })
    return clock.format(date)
  }
}

function isSameLocalDay(date: Date, otherDate: Date) {
  return (
    date.getFullYear() === otherDate.getFullYear() &&
    date.getMonth() === otherDate.getMonth() &&
    date.getDate() === otherDate.getDate()
  )
}

function padDatePart(value: number) {
  return String(value).padStart(2, "0")
}
