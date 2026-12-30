import type { MobileManager } from "./contracts"

// 未准备 SDK 的工作区也能正常构建。准备后 Metro 优先使用 .native.ts。
export function openDebugManager(): MobileManager | null {
  return null
}
