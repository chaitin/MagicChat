import type { Event, Subscribe, OnError } from './types.js'

// 先注册监听再读取初值。读取期间的变化合并为一次重读，具体失效条件由各领域提供。
export function watchQuery<T>(
  subscribe: Subscribe,
  read: () => Promise<T>,
  matches: (e: Event) => boolean,
  handler: (value: T) => void,
  onError?: OnError,
) {
  let active = true,
    running = false,
    dirty = false
  function report(error: unknown) {
    if (!active || !onError) return
    try {
      // 业务回调即使声明为 void 也可能返回 Promise，不能让它的失败中断订阅。
      void Promise.resolve(onError(error)).catch(() => {})
    } catch {
      // 错误回调自身的异常不能再交回同一个回调。
    }
  }
  const run = async () => {
    if (running) {
      dirty = true
      return
    }
    running = true
    try {
      do {
        dirty = false
        try {
          const value = await read()
          if (active) void Promise.resolve(handler(value)).catch(report)
        } catch (e) {
          report(e)
        }
      } while (active && dirty)
    } finally {
      running = false
    }
  }
  const stop = subscribe((e) => {
    if (matches(e)) void run()
  })
  void run()
  return () => {
    active = false
    stop()
  }
}
