import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { rtcWindowCommand } from "../../../web/tests/browser/rtc-window-command.mjs"

// Run by rtc-smoke.mjs against the explicitly started loopback Go/Vite fixture.
// Alice is the real Electron microphone; Bob uses a synthetic browser source.
export async function testElectronCall({ run: rawRun, port, session, callURL }) {
  const run = rtcWindowCommand(rawRun)
  const target = new URL(callURL)
  assert.equal(target.hostname, "127.0.0.1")
  assert.equal(target.pathname, "/tests/browser/rtc.html")
  const peerSession = session + "-peer"
  const peerURL = new URL("/tests/browser/rtc.html?user=bob&observeAudio=true", target)
  const rawPeer = (...args) =>
    execFileSync("agent-browser", ["--session", peerSession, ...args], {
      encoding: "utf8",
      timeout: 40000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
  const peer = rtcWindowCommand(rawPeer)
  const button = (client, name) => {
    client(
      "wait",
      "--fn",
      "Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&(b.getAttribute('aria-label')===" +
        JSON.stringify(name) +
        "||b.textContent.trim()===" +
        JSON.stringify(name) +
        "))",
    )
    return client("find", "role", "button", "click", "--name", name, "--exact")
  }
  const microphone = "button[aria-label=切换麦克风]"
  const media = (client) => JSON.parse(client("eval", "window.rtcTestMedia()"))
  const liveCapture = (m) => m.tracks.filter((t) => t.kind === "audio" && t.readyState === "live")
  async function waitMedia(client, predicate, label) {
    const deadline = Date.now() + 25000
    let latest
    while (Date.now() < deadline) {
      latest = media(client)
      if (predicate(latest)) return latest
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    throw new Error(label + ": " + JSON.stringify(latest))
  }
  async function cleanupConfirmed() {
    const deadline = Date.now() + 20000
    let status
    while (Date.now() < deadline) {
      status = await fetch(new URL("/__rtc-test/rtc-status", target)).then((response) =>
        response.json(),
      )
      if (status.active_leases === 0 && status.unconfirmed_rooms === 0) return
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    throw new Error("business/media cleanup not confirmed: " + JSON.stringify(status))
  }
  const targets = await fetch("http://127.0.0.1:" + port + "/json/list").then((response) =>
    response.json(),
  )
  const electron = targets.find((value) => value.url === target.href)
  assert.ok(electron, "Electron must be on the desktop production-component fixture")
  try {
    run("tab", electron.id)
    run("wait", "[aria-label=私聊] button[aria-label=语音通话]")
    peer(
      "--args",
      "--use-fake-ui-for-media-stream,--use-fake-device-for-media-stream,--autoplay-policy=no-user-gesture-required,--mute-audio",
      "open",
      peerURL.href,
    )
    peer("wait", "[aria-label=私聊] button[aria-label=语音通话]")
    assert.equal(media(run).tracks.length, 0)
    assert.equal(media(peer).tracks.length, 0)
    run("click", "[aria-label=私聊] button[aria-label=语音通话]")
    peer("wait", "--text", "接听")
    assert.equal(media(peer).tracks.length, 0, "incoming invitation must not capture microphone")
    button(peer, "接听")
    for (const client of [run, peer]) client("wait", microphone)
    for (const client of [run, peer]) {
      await waitMedia(
        client,
        (m) => m.tracks.every((t) => t.readyState === "ended"),
        "microphone default off",
      )
      button(client, "切换麦克风")
    }
    for (const client of [run, peer])
      await waitMedia(
        client,
        (m) => m.receivedPackets >= 10 && m.sentPackets >= 10,
        "bidirectional RTP",
      )
    console.log(
      "PASS Electron physical microphone and browser synthetic microphone exchange RTP through business admission and LiveKit",
    )
    button(run, "切换麦克风")
    await waitMedia(
      run,
      (m) => liveCapture(m).length > 0 && liveCapture(m).every((t) => !t.enabled),
      "muted capture",
    )
    const before = media(peer).receivedPackets
    button(run, "切换麦克风")
    await waitMedia(run, (m) => liveCapture(m).some((t) => t.enabled), "unmuted capture")
    await waitMedia(peer, (m) => m.receivedPackets > before + 10, "RTP after unmute")
    console.log(
      "PASS Electron microphone mute/unmute disables and restores the live track and remote RTP",
    )
    button(run, "挂断")
    peer("wait", "--text", "已结束")
    for (const client of [run, peer])
      await waitMedia(
        client,
        (m) =>
          m.tracks.every((t) => t.readyState === "ended") && m.peers.every((p) => p === "closed"),
        "hangup media cleanup",
      )
    const end = media(run)
    assert.ok(end.tracks.length >= 2, "observe both permission preflight and real SDK capture")
    console.log("PASS hangup ends captured audio tracks and closes both clients' peer connections")
    await cleanupConfirmed()
    console.log("PASS server confirms media room cleanup and releases account leases")
    for (const client of [run, peer]) button(client, "关闭通话窗口")
    peer("click", "[aria-label=私聊] button[aria-label=语音通话]")
    run("wait", "--text", "接听")
    assert.ok(
      media(run).tracks.every((track) => track.readyState === "ended"),
      "Electron incoming call must not start physical capture before acceptance",
    )
    button(run, "接听")
    for (const client of [run, peer]) {
      client("wait", microphone)
      button(client, "切换麦克风")
    }
    for (const client of [run, peer])
      await waitMedia(
        client,
        (m) => m.receivedPackets >= 10 && m.sentPackets >= 10,
        "reverse call RTP",
      )
    const counts = { electron: media(run), browser: media(peer) }
    console.log(
      "PASS Electron receives reverse call and exchanges audio after explicit microphone enable: " +
        JSON.stringify({
          electronReceived: counts.electron.receivedPackets,
          browserReceived: counts.browser.receivedPackets,
        }),
    )
    button(peer, "挂断")
    run("wait", "--text", "已结束")
    for (const client of [run, peer])
      await waitMedia(
        client,
        (m) =>
          m.tracks.every((t) => t.readyState === "ended") && m.peers.every((p) => p === "closed"),
        "reverse hangup cleanup",
      )
    await cleanupConfirmed()
    console.log("PASS remote hangup stops physical capture and server confirms all cleanup")
  } catch (error) {
    for (const [name, client] of [
      ["electron", run],
      ["browser", peer],
    ]) {
      try {
        console.error(name, client("snapshot", "-i"))
        console.error(name, JSON.stringify(media(client)))
      } catch {}
    }
    throw error
  } finally {
    try {
      peer("close")
    } catch {}
  }
}
