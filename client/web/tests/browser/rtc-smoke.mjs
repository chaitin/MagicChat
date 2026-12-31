import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
import { rtcWindowCommand } from "./rtc-window-command.mjs"

// Run after TestRTCBrowserFixture + the dedicated Vite configuration are ready.
// agent-browser drives real controls; only media capture devices are synthetic.
const base = process.env.RTC_BROWSER_URL ?? "http://127.0.0.1:17470"
const client = process.env.RTC_BROWSER_CLIENT ?? "web"
assert.ok(["web", "desktop"].includes(client))
assert.equal(
  new URL(base).hostname,
  "127.0.0.1",
  "run against the loopback test fixture"
)
const root = execFileSync(
  "agent-browser",
  ["session", "id", "--scope", "worktree", "--prefix", "rtc-smoke"],
  { encoding: "utf8" }
).trim()
const sessions = {
  alice: `${root}-${client}-alice`,
  bob: `${root}-${client}-bob`,
}
const flags =
  "--use-fake-ui-for-media-stream,--use-fake-device-for-media-stream,--auto-select-desktop-capture-source=Entire screen,--autoplay-policy=no-user-gesture-required"
function raw(user, ...args) {
  return execFileSync("agent-browser", ["--session", sessions[user], ...args], {
    encoding: "utf8",
    timeout: 40000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}
const commands = Object.fromEntries(
  Object.keys(sessions).map((user) => [
    user,
    rtcWindowCommand((...args) => raw(user, ...args)),
  ])
)
const run = (user, ...args) => commands[user](...args)
const button = (user, name) =>
  run(user, "find", "role", "button", "click", "--name", name, "--exact")
const wait = (user, condition) => run(user, "wait", "--fn", condition)
const ready = (user, name) =>
  wait(
    user,
    `Array.from(document.querySelectorAll('button')).some(b=>(b.getAttribute('aria-label')===${JSON.stringify(name)}||b.getAttribute('title')===${JSON.stringify(name)}||b.textContent.trim()===${JSON.stringify(name)})&&!b.disabled&&b.checkVisibility())`
  )
const click = (user, name) => {
  ready(user, name)
  button(user, name)
}
const text = (user, value) => run(user, "wait", "--text", value)
function close(user) {
  click(user, "关闭通话窗口")
}
function start(user, kind, mode) {
  const selector = `[aria-label="${kind === "call" ? "私聊" : "群聊"}"] button[aria-label="${mode === "video" ? "视频会议" : "语音通话"}"]`
  run(user, "wait", selector)
  run(user, "click", selector)
}
function join(user, mode) {
  click(user, `加入${mode === "video" ? "视频" : "语音"}会议`)
  click(user, "加入通话")
  ready(user, "切换麦克风")
}
function openManagement(user) {
  run(user, "wait", "details > summary")
  if (raw(user, "eval", "document.querySelector('details').open") !== "true")
    run(user, "click", "details > summary")
  wait(user, "document.querySelector('details')?.open === true")
}
const audio = (user) =>
  wait(
    user,
    "Array.from(document.querySelectorAll('audio')).some(e=>e.srcObject?.active&&!e.paused&&e.currentTime>0)"
  )
function sync(user) {
  const snapshot = Number(
    run(
      user,
      "eval",
      "Number(document.documentElement.dataset.rtcSnapshot ?? 0)"
    )
  )
  run(user, "eval", "window.dispatchEvent(new Event('magicchat-rtc-sync'))")
  wait(
    user,
    `Number(document.documentElement.dataset.rtcSnapshot ?? 0)>${snapshot}`
  )
}
function versionedAction(user, name, observer, expected) {
  for (let attempt = 0; attempt < 3; attempt++) {
    sync(user)
    const mutation = Number(
      run(
        user,
        "eval",
        "Number(document.documentElement.dataset.rtcMutation ?? 0)"
      )
    )
    click(user, name)
    wait(
      user,
      `Number(document.documentElement.dataset.rtcMutation ?? 0)>${mutation}`
    )
    if (
      run(user, "eval", "document.body.innerText.includes('状态已变化')") ===
      "true"
    ) {
      console.log(`RETRY refreshed version: ${name}`)
      continue
    }
    text(observer, expected)
    if (
      run(
        observer,
        "eval",
        `document.body.innerText.includes(${JSON.stringify(expected)})`
      ) === "true"
    )
      return
  }
  throw new Error(`host action did not converge: ${name}`)
}
const hostAction = (name, observer, expected) =>
  versionedAction("alice", name, observer, expected)

try {
  for (const user of Object.keys(sessions)) {
    run(
      user,
      "--args",
      flags,
      "open",
      `${base}/tests/browser/rtc.html?user=${user}&client=${client}`
    )
    ready(user, "来电设置")
  }
  if (process.env.RTC_BROWSER_SCENARIO !== "video") {
    // A rejected call never captures or plays remote media.
    start("alice", "call", "audio")
    click("bob", "拒绝")
    text("alice", "已结束")
    close("alice")
    console.log("PASS voice call rejection")
    start("alice", "call", "audio")
    click("bob", "接听")
    for (const user of Object.keys(sessions)) click(user, "切换麦克风")
    for (const user of Object.keys(sessions)) audio(user)
    click("alice", "挂断")
    text("bob", "已结束")
    for (const user of Object.keys(sessions)) close(user)
    console.log("PASS voice call accept, bidirectional audio and hangup")
    start("alice", "meeting", "audio")
    ready("alice", "切换麦克风")
    join("bob", "audio")
    openManagement("alice")
    versionedAction("bob", "举手", "alice", "已举手")
    hostAction("请求开麦", "bob", "主持人请求你开启麦克风")
    click("bob", "暂不开启")
    hostAction("锁定会议", "bob", "已锁定")
    hostAction("仅关闭麦克风", "bob", "麦克风受限")
    hostAction("解除麦克风限制", "alice", "仅关闭麦克风")
    hostAction("禁止音频", "bob", "禁止音频")
    hostAction("允许音频", "alice", "禁止音频")
    hostAction("联席主持人", "bob", "联席主持人")
    click("alice", "结束会议")
    text("bob", "已结束")
    for (const user of Object.keys(sessions)) close(user)
    console.log(
      "PASS audio meeting join, raise hand, consent, lock, audio restrictions, cohost, end"
    )
  }
  start("alice", "meeting", "video")
  ready("alice", "切换摄像头")
  join("bob", "video")
  openManagement("alice")
  for (const user of Object.keys(sessions)) click(user, "切换摄像头")
  for (const user of Object.keys(sessions)) {
    wait(
      user,
      "Array.from(document.querySelectorAll('video')).filter(e=>e.videoWidth>0&&e.getVideoPlaybackQuality().totalVideoFrames>5).length>=2"
    )
    click(user, "发言人视图")
    click(user, "宫格视图")
  }
  if (process.env.RTC_BROWSER_SHARE === "true") {
    click("alice", "共享屏幕")
    wait(
      "alice",
      "document.querySelector('button[aria-label=共享屏幕]')?.getAttribute('aria-pressed')==='true'"
    )
    wait(
      "bob",
      "Array.from(document.querySelectorAll('video')).some(e=>e.getAttribute('aria-label')?.includes('屏幕共享')&&e.videoWidth>0&&e.getVideoPlaybackQuality().totalVideoFrames>5)"
    )
    click("alice", "共享屏幕")
    console.log("PASS browser screen capture and remote video")
  }
  click("alice", "移除")
  wait(
    "bob",
    "!document.querySelector('button[aria-label=切换麦克风]') && Array.from(document.querySelectorAll('video')).every(e=>!e.srcObject?.active)"
  )
  click("alice", "结束会议")
  text("alice", "已结束")
  close("alice")
  console.log(
    "PASS video meeting with decoded video, view switching and member removal"
  )
} catch (error) {
  for (const user of Object.keys(sessions)) {
    try {
      console.error(user, run(user, "snapshot", "-i"))
      console.error(
        user,
        run(
          user,
          "eval",
          "JSON.stringify(Array.from(document.querySelectorAll('video')).map(e=>({width:e.videoWidth,height:e.videoHeight,paused:e.paused,frames:e.getVideoPlaybackQuality().totalVideoFrames,rect:e.getBoundingClientRect().toJSON(),track:e.srcObject?.getVideoTracks().map(t=>({id:t.id,state:t.readyState,muted:t.muted}))})))"
        )
      )
    } catch {}
  }
  throw error
} finally {
  for (const user of Object.keys(sessions)) {
    if (process.env.RTC_BROWSER_KEEP_OPEN === "true") continue
    try {
      run(user, "close")
    } catch {
      /* Preserve the original assertion error. */
    }
  }
}
