export const USER_REPORT_REASONS = [
  { label: "色情低俗", value: "sexual_content" },
  { label: "暴力或威胁", value: "violence_or_threat" },
  { label: "骚扰或辱骂", value: "harassment_or_abuse" },
  { label: "仇恨或歧视", value: "hate_or_discrimination" },
  { label: "诈骗", value: "fraud" },
  { label: "垃圾广告", value: "spam" },
  { label: "违法违规", value: "illegal_content" },
  { label: "侵犯隐私或知识产权", value: "privacy_or_ip_violation" },
  { label: "其他", value: "other" },
] as const

export type UserReportReason = (typeof USER_REPORT_REASONS)[number]["value"]
