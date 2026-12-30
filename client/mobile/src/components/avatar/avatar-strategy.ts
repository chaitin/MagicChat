export type AppAvatarType = "app" | "group" | "project" | "user"

// 白色混入 20% 主题绿（#07C160），使用实色以免透出列表或深色主题的背景。
export const AVATAR_IMAGE_BACKGROUND = "#CDF3DF"
export const AVATAR_FALLBACK_ICON_STROKE_WIDTH = 1.5
export const AVATAR_FALLBACK_ICON_SCALE = 26 / 44

export function getAvatarFallbackIconSize(size: number) {
  return Math.max(8, Math.min(32, size * AVATAR_FALLBACK_ICON_SCALE))
}

export function getAvatarFallbackColor(type: AppAvatarType) {
  return ({ app: "blue", group: "yellow", project: "orange", user: "indigo" } as const)[type]
}
