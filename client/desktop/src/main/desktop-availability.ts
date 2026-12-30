import { execFile, spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { promisify } from "node:util"

type SetBlocked = (reason: string, blocked: boolean) => void

// Linux 上 Electron 不发送 lock-screen。只订阅桌面屏保对象，不监听其他总线消息。
export function screenSaverState(service: string, line: string): boolean | undefined {
  if (!line.includes(service + ".ActiveChanged ")) return undefined
  const value = /\((true|false),?\)\s*$/.exec(line)?.[1]
  return value === undefined ? undefined : value === "true"
}

const run = promisify(execFile)
const RETRY_MS = 5000
const busArgs = (service: string) => [
  "--session",
  "--dest",
  service,
  "--object-path",
  "/" + service.replaceAll(".", "/"),
]

async function readLockState(service: string, hasOwner: boolean) {
  const options = { timeout: 1500, maxBuffer: 4096 }
  try {
    if (hasOwner) {
      const { stdout } = await run(
        "gdbus",
        ["call", ...busArgs(service), "--method", service + ".GetActive"],
        options,
      )
      const value = /^\((true|false),?\)$/.exec(stdout.trim())?.[1]
      return value === undefined ? undefined : value === "true"
    }
    // 屏保进程不在时只接受当前登录会话的明确答复，不能把掉线当作解锁。
    const { stdout } = await run(
      "loginctl",
      ["show-session", "self", "--property=LockedHint", "--value"],
      options,
    )
    const value = stdout.trim()
    return value === "yes" ? true : value === "no" ? false : undefined
  } catch {
    return undefined
  }
}

type Listen = (line: (text: string) => void, close: (missing: boolean) => void) => () => void

function monitor(service: string, line: Parameters<Listen>[0], close: Parameters<Listen>[1]) {
  const child = spawn("gdbus", ["monitor", ...busArgs(service)], {
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LC_ALL: "C" },
  })
  const lines = createInterface({ input: child.stdout })
  lines.on("line", line)
  let missing = false
  child.on("error", (error: NodeJS.ErrnoException) => {
    missing = error.code === "ENOENT"
  })
  child.once("close", () => close(missing))
  return () => {
    lines.close()
    child.kill()
  }
}

export function watchLinuxScreenSaver(
  service: string,
  setBlocked: SetBlocked,
  listen: Listen = (line, close) => monitor(service, line, close),
  query = (owner: boolean) => readLockState(service, owner),
) {
  let stopped = false
  let locked = false
  let revision = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let disconnect: (() => void) | undefined

  function update(value: boolean) {
    clearTimeout(retry)
    revision++
    locked = value
    setBlocked(service, value)
  }

  async function sync(owner: boolean) {
    clearTimeout(retry)
    const id = ++revision
    if (!owner && !locked) return
    const value = await query(owner)
    // 先前连接的查询或慢查询不能覆盖后来收到的 ActiveChanged。
    if (stopped || id !== revision) return
    if (value !== undefined) update(value)
    if (locked && (!owner || value === undefined)) {
      retry = setTimeout(() => void sync(owner), RETRY_MS)
    }
  }

  function connect() {
    disconnect = listen(
      (line) => {
        if (stopped) return
        const value = screenSaverState(service, line)
        if (value !== undefined) update(value)
        else if (line.startsWith("The name " + service + " is owned by ")) void sync(true)
        else if (line.startsWith("The name " + service + " does not have an owner"))
          void sync(false)
      },
      (missing) => {
        if (stopped) return
        disconnect = undefined
        void sync(false)
        if (!missing) reconnect = setTimeout(connect, RETRY_MS)
      },
    )
  }
  connect()
  return () => {
    stopped = true
    clearTimeout(retry)
    clearTimeout(reconnect)
    disconnect?.()
  }
}

function watchLinuxScreenSavers(setBlocked: SetBlocked) {
  const watchers = ["org.freedesktop.ScreenSaver", "org.gnome.ScreenSaver"].map((service) =>
    watchLinuxScreenSaver(service, setBlocked),
  )
  return () => watchers.forEach((stop) => stop())
}

export function watchDesktopAvailability(
  power: NodeJS.EventEmitter,
  changed: (unavailable: boolean) => void,
  watchScreenSavers = process.platform === "linux" ? watchLinuxScreenSavers : undefined,
) {
  // 每个事件只能解除自己对应的限制。唤醒不等于解锁，切回会话也不等于唤醒。
  const reasons = new Set<string>()
  const setBlocked: SetBlocked = (reason, blocked) => {
    const previous = reasons.size > 0
    if (blocked) reasons.add(reason)
    else reasons.delete(reason)
    const unavailable = reasons.size > 0
    if (previous !== unavailable) changed(unavailable)
  }
  const events: Record<string, () => void> = {
    "lock-screen": () => setBlocked("locked", true),
    "unlock-screen": () => setBlocked("locked", false),
    suspend: () => setBlocked("suspended", true),
    resume: () => setBlocked("suspended", false),
    "user-did-resign-active": () => setBlocked("inactive", true),
    "user-did-become-active": () => setBlocked("inactive", false),
  }
  for (const [event, handler] of Object.entries(events)) power.on(event, handler)
  const stopWatching = watchScreenSavers?.(setBlocked)
  return () => {
    stopWatching?.()
    for (const [event, handler] of Object.entries(events)) power.off(event, handler)
  }
}
