import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { rtcWindowCommand } from "./rtc-window-command.mjs"

const base = process.env.RTC_BROWSER_URL ?? "http://127.0.0.1:17470"
assert.equal(new URL(base).hostname, "127.0.0.1")
assert.ok(
  process.env.RTC_CALIBRATION_OUTPUT,
  "RTC_CALIBRATION_OUTPUT is required"
)
const output = path.resolve(process.env.RTC_CALIBRATION_OUTPUT)
mkdirSync(output, { recursive: true })
const seconds = Number(process.env.RTC_CALIBRATION_SECONDS ?? 15)
assert.ok(Number.isInteger(seconds) && seconds >= 5 && seconds <= 60)
const root = execFileSync(
  "agent-browser",
  ["session", "id", "--scope", "worktree", "--prefix", "rtc-calibration"],
  { encoding: "utf8" }
).trim()
const members = Number(process.env.RTC_CALIBRATION_MEMBERS ?? 2)
assert.ok(
  Number.isInteger(members) && members >= 2 && members <= 9,
  "local browser calibration supports 2–9 instances"
)
const users = [
  "alice",
  "bob",
  ...Array.from({ length: members - 2 }, (_, index) => String(index + 2)),
]
const sessions = Object.fromEntries(
  users.map((user) => [user, `${root}-${user}`])
)
const raw = (user, ...args) =>
  execFileSync("agent-browser", ["--session", sessions[user], ...args], {
    encoding: "utf8",
    timeout: 45000,
  }).trim()
process.once("SIGTERM", () => {
  for (const user of users) {
    try {
      raw(user, "close")
    } catch {}
  }
  process.exit(143)
})
const commands = Object.fromEntries(
  users.map((user) => [user, rtcWindowCommand((...args) => raw(user, ...args))])
)
const run = (user, ...args) => commands[user](...args)
const evaluate = (user, source) =>
  JSON.parse(run(user, "eval", "-b", Buffer.from(source).toString("base64")))
const meetingEval = (user, source) => {
  const tabs = JSON.parse(raw(user, "tab", "--json")).data.tabs
  const popup = tabs.find(
    (tab) => tab.url === "about:blank" && /会议/.test(tab.title)
  )
  assert.ok(popup, "meeting window is required")
  raw(user, "tab", popup.tabId)
  raw(user, "tab", "keep", "live")
  return raw(user, "eval", "-b", Buffer.from(source).toString("base64"))
}
const click = (user, name) => {
  run(
    user,
    "wait",
    "--fn",
    `Array.from(document.querySelectorAll('button')).some(b=>(b.getAttribute('aria-label')===${JSON.stringify(name)}||b.textContent.trim()===${JSON.stringify(name)})&&!b.disabled&&b.checkVisibility())`
  )
  run(user, "find", "role", "button", "click", "--name", name, "--exact")
}
const flags = [
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
]
if (process.env.RTC_CALIBRATION_VIDEO)
  flags.push(
    `--use-file-for-fake-video-capture=${path.resolve(process.env.RTC_CALIBRATION_VIDEO)}`
  )
const failures = []
try {
  for (const user of users) {
    raw(
      user,
      "--args",
      flags.join(","),
      "open",
      `${base}/tests/browser/rtc.html?user=${user}&observeAudio=true`
    )
    raw(user, "tab", "keep", "live")
    run(user, "wait", "--text", "私聊")
  }
  run("alice", "click", '[aria-label="群聊"] button[aria-label="视频会议"]')
  click("alice", "切换摄像头")
  click("alice", "切换麦克风")
  for (const user of users.slice(1)) {
    click(user, "加入视频会议")
    click(user, "加入通话")
    click(user, "切换摄像头")
    click(user, "切换麦克风")
  }
  for (const quality of ["360p", "720p"]) {
    for (const user of users) {
      run(user, "select", '[aria-label="摄像头清晰度"]', quality)
      run(
        user,
        "wait",
        "--fn",
        "Array.from(document.querySelectorAll('video')).filter(e=>e.videoWidth>0&&e.getVideoPlaybackQuality().totalVideoFrames>5).length>=2"
      )
      // Capture cadence inside the actual meeting window, independently of CLI polling.
      meetingEval(
        user,
        `(() => {
        window.rtcCalibrationFrames = [];
        for (const video of document.querySelectorAll('video')) {
          const record = { label: video.getAttribute('aria-label'), samples: [] };
          window.rtcCalibrationFrames.push(record);
          const deadline = performance.now() + ${seconds + 3} * 1000;
          const observe = (now, meta) => {
            record.samples.push({now, frames: meta.presentedFrames, mediaTime: meta.mediaTime, width: video.videoWidth, height: video.videoHeight});
            if (performance.now() < deadline) video.requestVideoFrameCallback(observe);
          };
          video.requestVideoFrameCallback(observe);
        }
      })()`
      )
    }
    const data = Object.fromEntries(users.map((user) => [user, []]))
    for (let second = 0; second <= seconds; second++) {
      for (const user of users) {
        data[user].push(evaluate(user, "window.rtcTestStats()"))
      }
      if (second < seconds)
        await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    for (const user of users) {
      const frames = JSON.parse(
        meetingEval(user, "window.rtcCalibrationFrames")
      )
      writeFileSync(
        path.join(output, `${quality}-${user}.json`),
        JSON.stringify(
          {
            quality,
            user,
            members,
            mode: "headless-calibration",
            samples: data[user],
            presented: frames,
          },
          null,
          2
        )
      )
      const last = data[user].at(-1)
      const outbound = last.reports.filter(
        (item) => item.type === "outbound-rtp" && item.kind === "video"
      )
      const inbound = last.reports.filter(
        (item) => item.type === "inbound-rtp" && item.kind === "video"
      )
      const expected = {
        "360p": [640, 360],
        "720p": [1280, 720],
      }[quality]
      if (
        !last.tracks.some(
          (track) =>
            track.kind === "video" &&
            track.width === expected[0] &&
            track.height === expected[1]
        )
      )
        failures.push(
          `${quality}/${user}: capture did not reach requested dimensions`
        )
      if (
        !Array.isArray(frames) ||
        !frames.some((video) => video.samples.length > 1)
      )
        failures.push(`${quality}/${user}: no presentation cadence samples`)
      if (
        !outbound.some((item) => item.framesEncoded > 0) ||
        !inbound.some((item) => item.framesDecoded > 0)
      )
        failures.push(`${quality}/${user}: no encoded or decoded video`)
      if (inbound.filter((item) => item.framesDecoded > 0).length < members - 1)
        failures.push(
          `${quality}/${user}: missing expected remote video decoders`
        )
      console.log(
        JSON.stringify({
          quality,
          user,
          capture: last.tracks.filter((track) => track.kind === "video"),
          outbound: outbound.map((item) => ({
            width: item.frameWidth,
            height: item.frameHeight,
            fps: item.framesPerSecond,
          })),
          inbound: inbound.map((item) => ({
            width: item.frameWidth,
            height: item.frameHeight,
            fps: item.framesPerSecond,
          })),
        })
      )
    }
  }
  click("alice", "结束会议")
  let cleanup
  for (let attempt = 0; attempt < 30; attempt++) {
    cleanup = await fetch(`${base}/__rtc-test/rtc-status`).then((r) => r.json())
    if (cleanup.active_leases === 0 && cleanup.unconfirmed_rooms === 0) break
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  writeFileSync(
    path.join(output, "cleanup-initial.json"),
    JSON.stringify(cleanup)
  )
  assert.deepEqual(failures, [])
  assert.equal(cleanup.active_leases, 0)
  assert.equal(cleanup.unconfirmed_rooms, 0)
} catch (error) {
  for (const user of users) {
    try {
      writeFileSync(
        path.join(output, `failure-${user}-tabs.json`),
        raw(user, "tab", "--json")
      )
      writeFileSync(
        path.join(output, `failure-${user}.txt`),
        run(user, "snapshot", "-i")
      )
      writeFileSync(
        path.join(output, `failure-${user}-media.json`),
        JSON.stringify(evaluate(user, "window.rtcTestMedia()"), null, 2)
      )
    } catch {}
  }
  throw error
} finally {
  for (const user of users) {
    try {
      raw(user, "close")
    } catch {}
  }
}
