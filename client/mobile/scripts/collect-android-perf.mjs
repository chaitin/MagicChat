import { execFileSync } from "node:child_process"

// 只读指定设备上的独立包；不启动应用、不清空日志或图形统计，不把其他日志带回主机。
const [, , adb, serial] = process.argv
if (!adb || !serial) throw Error("用法：node scripts/collect-android-perf.mjs <adb 路径> <设备序列号>")
const app = "cloud.baizhi.chat.sdkdebug"
function shell(command) {
  return execFileSync(adb, ["-s", serial, "shell", command], {
    encoding: "utf8",
    timeout: 15000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
}
const pid = shell("pidof " + app)
if (!/^\d+$/.test(pid)) throw Error("独立包未运行或进程不唯一，请先手动打开独立包。")
const memory = shell(
  "dumpsys meminfo " +
    app +
    " | grep -E '^ *(TOTAL PSS:|Native Heap:|Java Heap:|Graphics:|Native Heap +[0-9]|Views: +[0-9]|Bitmap( [(]malloced[)])?:? +[0-9])'",
)
const frames = shell(
  "dumpsys gfxinfo " +
    app +
    " | grep -E '^(Stats since:|Total frames rendered:|Janky frames:|[0-9]+th percentile:)' ",
)
const avatars = shell(
  "logcat -d --pid=" +
    pid +
    " -v raw -s ReactNativeJS:I '*:S' | grep -E '^\\[mobile-perf\\] ' | grep -Eo 'sdk\\.avatar_(animated|static|read|join|reuse|memory):n=[0-9]+' | cat",
)
const resources = shell(
  "logcat -d --pid=" +
    pid +
    " -v raw -s ReactNativeJS:I '*:S' | grep -E '^\\[mobile-memory\\] \\{\"avatars\":[0-9]+(,\"(chatAvatars|avatarFiles|historyPages|historyRows|attachments|jsUsedKiB|jsTotalKiB)\":[0-9]+)*\\}$' | tail -1",
)
const traces = shell(
  "logcat -d --pid=" + pid + " -v raw -s ReactNativeJS:I '*:S' | awk '/^\\[mobile-startup\\] / {print}'",
)
if (shell("pidof " + app) !== pid) throw Error("采样期间进程切换，结果已丢弃。")

const number = (text, pattern) => {
  const match = pattern.exec(text)
  return match ? Number(match[1]) : null
}
const mib = (field, source = memory) => {
  const kb = number(source, field)
  return kb === null ? null : Number((kb / 1024).toFixed(1))
}
const avatarCounts = new Map()
for (const [, kind, n] of avatars.matchAll(/sdk\.avatar_(animated|static|read|join|reuse|memory):n=(\d+)/g)) {
  avatarCounts.set(kind, (avatarCounts.get(kind) ?? 0) + Number(n))
}
const samples = []
for (const line of traces.split(/\r?\n/)) {
  if (!line.startsWith("[mobile-startup] ")) continue
  try {
    const { phase, atMs, elapsedMs, count, loaded } = JSON.parse(line.slice("[mobile-startup] ".length))
    if (!Number.isFinite(atMs) || atMs < 0) continue
    samples.push({ phase, atMs, elapsedMs, count, loaded })
  } catch {
    /* 丢弃截断的行，不输出原始日志。 */
  }
}
const totals = (phase) => {
  const rows = samples.filter(
    (row) => row.phase === phase && Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0,
  )
  if (!rows.length) return null
  const times = rows.map((r) => r.elapsedMs).sort((a, b) => a - b)
  const counts = rows.map((row) => row.count).filter(Number.isSafeInteger)
  const percentile = (p) => times[Math.ceil(p * times.length) - 1]
  return {
    次数: times.length,
    P50: percentile(0.5),
    P95: times.length >= 20 ? percentile(0.95) : null,
    最大: times.at(-1),
    ...(counts.length ? { 条数范围: [Math.min(...counts), Math.max(...counts)] } : {}),
  }
}
const first = samples.find(
  (r) =>
    r.phase === "messages.list.commit" &&
    Number.isSafeInteger(r.count) &&
    r.count > 0 &&
    Number.isSafeInteger(r.loaded),
)
const total = number(frames, /Total frames rendered:\s*(\d+)/)
const jank = number(frames, /Janky frames:\s*(\d+)/)
console.log(
  JSON.stringify(
    {
      内存MiB: {
        PSS: mib(/TOTAL PSS:\s*(\d+)/),
        RSS: mib(/TOTAL RSS:\s*(\d+)/),
        原生堆: mib(/Native Heap:\s*(\d+)/),
        原生堆已分配: mib(/Native Heap +(?:\d+ +){6,}(\d+) +\d+ *$/m),
        原生堆空闲: mib(/Native Heap +(?:\d+ +){7,}(\d+) *$/m),
        系统位图: mib(/\bBitmap(?: \(malloced\))?:? +\d+ +(\d+)/),
        Java堆: mib(/Java Heap:\s*(\d+)/),
        图形: mib(/Graphics:\s*(\d+)/),
      },
      系统视图数: number(memory, /Views: +(\d+)/),
      系统位图数: number(memory, /\bBitmap(?: \(malloced\))?:? +(\d+)/),
      最近前台快照: resources
        ? {
            JS堆已用MiB: mib(/"jsUsedKiB":(\d+)/, resources),
            JS堆容量MiB: mib(/"jsTotalKiB":(\d+)/, resources),
            非聊天头像组件: number(resources, /"avatars":(\d+)/),
            聊天头像组件: number(resources, /"chatAvatars":(\d+)/),
            共享头像索引: number(resources, /"avatarFiles":(\d+)/),
            历史页: number(resources, /"historyPages":(\d+)/),
            已确认消息行: number(resources, /"historyRows":(\d+)/),
            附件持有待释放: number(resources, /"attachments":(\d+)/),
          }
        : null,
      头像加载次数: avatarCounts.size
        ? {
            动图: avatarCounts.get("animated") ?? 0,
            静图: avatarCounts.get("static") ?? 0,
            SDK读取: avatarCounts.get("read") ?? null,
            合并在途: avatarCounts.get("join") ?? null,
            挂载期复用: avatarCounts.get("reuse") ?? null,
            图片内存命中: avatarCounts.get("memory") ?? null,
          }
        : null,
      系统累计绘制: {
        统计起点毫秒: number(frames, /Stats since:\s*(\d+)\d{6}ns/),
        总帧数: total,
        卡顿帧: jank,
        卡顿百分比: total && jank !== null ? Number(((100 * jank) / total).toFixed(2)) : null,
        P50毫秒: number(frames, /50th percentile:\s*(\d+)ms/),
        P95毫秒: number(frames, /95th percentile:\s*(\d+)ms/),
      },
      首条非空列表提交: first
        ? { 模块加载后毫秒: first.atMs, 行数: first.count, 含末条消息: first.loaded }
        : null,
      自动恢复毫秒: totals("sdk.restore.ready"),
      会话快照毫秒: totals("sdk.list.ready"),
      打开会话毫秒: totals("conversation.open.ready"),
      上翻历史毫秒: totals("conversation.history.ready"),
      断线到就绪毫秒: totals("realtime.reconnected"),
      就绪到首次成功同步毫秒: totals("realtime.first-sync"),
    },
    null,
    2,
  ),
)
