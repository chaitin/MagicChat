import {
  CalendarDays,
  LogIn,
  Phone,
  Video,
  ArrowUpRight,
} from "@/components/icons"
import {
  meetingHomeActions,
  meetingActionParams,
  type MeetingHomeAction,
} from "../../../../shared/meeting-home"
import { useOpenMeeting } from "./rtc-launch-context"

const icons = {
  phone: Phone,
  video: Video,
  calendar: CalendarDays,
  join: LogIn,
}
export function MeetingsHome() {
  const meeting = useOpenMeeting()
  const enabled = meeting.enabled
  const launch = (action: MeetingHomeAction) =>
    meeting.open("/", meetingActionParams(action))
  return (
    <main
      aria-label="会议工作台"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background text-foreground"
    >
      <header className="border-b border-border px-6 py-5">
        <h1 className="text-lg font-semibold">会议</h1>
      </header>
      <div className="mx-auto w-full max-w-4xl px-6 py-10 sm:px-10 sm:py-14">
        <div className="flex items-center gap-4 sm:gap-5">
          <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-xgui-brand/10 text-xgui-brand">
            <Video className="size-7" aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">
              让每一次交流，更进一步
            </h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              随时发起讨论，或为下一次相聚做好安排。
            </p>
          </div>
        </div>
        {!enabled && (
          <p role="status" className="mt-6 text-sm text-muted-foreground">
            会议服务暂不可用
          </p>
        )}
        <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {meetingHomeActions.map((action) => {
            const Icon = icons[action.icon]
            return (
              <button
                key={action.id}
                type="button"
                disabled={!enabled}
                onClick={() => launch(action.id)}
                className="group flex min-w-0 cursor-pointer items-start gap-4 rounded-2xl border border-border bg-card p-6 text-left shadow-sm transition-colors hover:border-xgui-brand/40 hover:bg-xgui-brand/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-xgui-brand disabled:cursor-default disabled:opacity-50"
              >
                <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-xgui-brand/10 text-xgui-brand">
                  <Icon className="size-6" strokeWidth={1.7} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold">
                    {action.title}
                  </span>
                  <span className="mt-2 block text-sm leading-6 text-muted-foreground">
                    {action.description}
                  </span>
                </span>
                <ArrowUpRight
                  className="mt-1 size-4 shrink-0 text-muted-foreground group-hover:text-xgui-brand"
                  aria-hidden
                />
              </button>
            )
          })}
        </div>
        <p className="mt-6 text-xs leading-5 text-muted-foreground">
          会议创建与参会将在独立窗口中进行，方便你同时处理聊天和文档。
        </p>
      </div>
    </main>
  )
}
