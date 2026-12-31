export type MeetingHomeAction = "audio" | "video" | "schedule" | "join"

export const meetingHomeActions = [
  {
    id: "audio",
    title: "语音会议",
    description: "轻松开启讨论，让交流更专注",
    icon: "phone",
  },
  {
    id: "video",
    title: "视频会议",
    description: "面对面沟通，共享每一个想法",
    icon: "video",
  },
  {
    id: "schedule",
    title: "预约会议",
    description: "提前安排时间，邀请成员准时相聚",
    icon: "calendar",
  },
  {
    id: "join",
    title: "加入会议",
    description: "输入会议号，快速进入会议",
    icon: "join",
  },
] as const

export function meetingActionParams(
  action: MeetingHomeAction,
): Record<string, string> {
  return action === "audio" || action === "video"
    ? { media_mode: action }
    : { action }
}
