// 旧 Provider 会被静态导入。Android 不链接通知原生模块，也不把其 JS 初始化代码带入包中。
export function notificationModule(): typeof import("expo-notifications") {
  throw Error("notifications_disabled")
}
