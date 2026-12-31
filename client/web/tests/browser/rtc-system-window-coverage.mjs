import { writeFileSync, appendFileSync } from "node:fs"
import path from "node:path"

// CDP is only used for native window operations and observations without
// activation. agent-browser has no native minimize/occlude command.
export async function runRtcWindowCoverage({ raw, output, members, quality, seconds = 8 }) {
  const info = JSON.parse(raw("get", "cdp-url", "--json"))
  const ws = new WebSocket(info.data.cdpUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true })
    ws.addEventListener("error", reject, { once: true })
  })
  let sequence = 0
  const pending = new Map()
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data), request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id); clearTimeout(request.timer)
    message.error ? request.reject(Error(JSON.stringify(message.error))) : request.resolve(message.result)
  })
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(Error("CDP timeout: " + method)) }, 20000)
    pending.set(id, { resolve, reject, timer })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const result = { members, quality, stages: [], actions: [], nativeWindows: true, visibilityInjected: false, focusEmulationDisabled: true }
  let opener, popup, openerWindow, popupWindow, coverId, popupSession
  const evalPopup = async expression => {
    const reply = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, popupSession)
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.text + " " + reply.exceptionDetails.exception?.description)
    return reply.result.value
  }
  const action = (name, data = {}) => {
    const value = { name, utc: new Date().toISOString(), ...data }
    result.actions.push(value)
    appendFileSync(path.join(output, "window-actions.jsonl"), JSON.stringify(value) + "\n")
  }
  const stage = async name => {
    const start = Date.now(), samples = []
    action("stage-start", { stage: name, seconds })
    await sleep(2000)
    while (Date.now() - start < (seconds + 2) * 1000) {
      const now = await evalPopup("(async () => ({utc:new Date().toISOString(),ownerVisibility:window.opener.document.visibilityState,displayVisibility:document.visibilityState,displayFocus:document.hasFocus(),pip:!!document.pictureInPictureElement,media:await window.opener.rtcTestStats(),videos:[...document.querySelectorAll('video')].map(v=>({label:v.getAttribute('aria-label'),track:v.srcObject?.getVideoTracks?.()[0]?.id,width:v.videoWidth,height:v.videoHeight,frames:v.getVideoPlaybackQuality().totalVideoFrames,dropped:v.getVideoPlaybackQuality().droppedVideoFrames,time:v.currentTime,paused:v.paused,pip:document.pictureInPictureElement===v}))}))()")
      samples.push(now)
      appendFileSync(path.join(output, "window-samples.jsonl"), JSON.stringify({ stage: name, ...now }) + "\n")
      await sleep(1000)
    }
    const windowState = await send("Browser.getWindowBounds", { windowId: popupWindow.windowId })
    result.stages.push({ name, startUTC: new Date(start).toISOString(), endUTC: new Date().toISOString(), windowState, samples })
    action("stage-end", { stage: name })
  }
  try {
    const targets = (await send("Target.getTargets")).targetInfos
    opener = targets.find(t => t.type === "page" && t.url.includes("/tests/browser/rtc.html"))
    popup = targets.find(t => t.type === "page" && t.url === "about:blank" && /会议/.test(t.title))
    if (!opener || !popup) throw Error("product media owner or meeting popup missing")
    popupSession = (await send("Target.attachToTarget", { targetId: popup.targetId, flatten: true })).sessionId
    openerWindow = await send("Browser.getWindowForTarget", { targetId: opener.targetId })
    popupWindow = await send("Browser.getWindowForTarget", { targetId: popup.targetId })
    result.originalWindows = { opener: openerWindow, popup: popupWindow }
    // Disable the old driver's focus emulation before native visibility checks.
    const tabs = JSON.parse(raw("tab", "--json")).data.tabs
    for (const tab of tabs.filter(t => t.url.includes("/tests/browser/rtc.html") || (t.url === "about:blank" && /会议/.test(t.title)))) raw("tab", "keep", "throttled", tab.tabId)
    await send("Browser.setWindowBounds", { windowId: popupWindow.windowId, bounds: { windowState: "normal" } })
    await send("Target.activateTarget", { targetId: popup.targetId })
    await stage("native-visible")
    await send("Browser.setWindowBounds", { windowId: openerWindow.windowId, bounds: { windowState: "minimized" } })
    await send("Target.activateTarget", { targetId: popup.targetId })
    await stage("opener-minimized-popup-visible")
    coverId = (await send("Target.createTarget", { url: "about:blank", newWindow: true, background: false })).targetId
    const coverWindow = await send("Browser.getWindowForTarget", { targetId: coverId })
    const b = (await send("Browser.getWindowBounds", { windowId: popupWindow.windowId })).bounds
    await send("Browser.setWindowBounds", { windowId: coverWindow.windowId, bounds: { left: b.left - 10, top: b.top - 10, width: b.width + 20, height: b.height + 20 } })
    await send("Target.activateTarget", { targetId: coverId })
    await stage("native-occluded")
    await send("Target.closeTarget", { targetId: coverId }); coverId = undefined
    await send("Browser.setWindowBounds", { windowId: popupWindow.windowId, bounds: { windowState: "minimized" } })
    await stage("popup-minimized")
    await send("Browser.setWindowBounds", { windowId: popupWindow.windowId, bounds: { windowState: "normal" } })
    await send("Target.activateTarget", { targetId: popup.targetId })
    await stage("native-restored")
    // Trusted click requests real PiP. Never fabricate its events.
    const pipAvailable = await evalPopup("(() => {const v=[...document.querySelectorAll('video')].filter(v=>v.srcObject?.getVideoTracks?.().length).sort((a,b)=>b.videoWidth-a.videoWidth)[0];if(!v||!document.pictureInPictureEnabled||!v.requestPictureInPicture)return false;const button=document.createElement('button');button.id='rtc-native-pip';button.textContent='测试画中画';button.style.cssText='position:fixed;top:0;left:0;z-index:2147483647;padding:20px;background:white;color:black';button.onclick=()=>v.requestPictureInPicture().then(()=>window.rtcNativePip={ok:true,utc:new Date().toISOString()}).catch(e=>window.rtcNativePip={ok:false,error:String(e)});document.body.append(button);return true})()")
    result.pipAvailable = pipAvailable
    if (pipAvailable) {
      const tab = JSON.parse(raw("tab", "--json")).data.tabs.find(t => t.url === "about:blank" && /会议/.test(t.title))
      raw("tab", tab.tabId); raw("click", "#rtc-native-pip"); await sleep(1000)
      result.pipRequest = await evalPopup("window.rtcNativePip")
      if (result.pipRequest?.ok) {
        await send("Browser.setWindowBounds", { windowId: popupWindow.windowId, bounds: { windowState: "minimized" } })
        await stage("real-pip-popup-minimized")
        await evalPopup("document.exitPictureInPicture()")
        await stage("pip-exited-still-minimized")
      }
    }
  } catch (error) {
    result.error = String(error); action("coverage-error", { error: result.error })
  } finally {
    try {
      if (coverId) await send("Target.closeTarget", { targetId: coverId })
      if (popupSession) await evalPopup("(async()=>{if(document.pictureInPictureElement)await document.exitPictureInPicture();document.querySelector('#rtc-native-pip')?.remove();return true})()")
      for (const win of [openerWindow, popupWindow].filter(Boolean)) {
        await send("Browser.setWindowBounds", { windowId: win.windowId, bounds: { windowState: "normal" } })
        const b = win.bounds
        await send("Browser.setWindowBounds", { windowId: win.windowId, bounds: { left: b.left, top: b.top, width: b.width, height: b.height } })
      }
      if (popup) await send("Target.activateTarget", { targetId: popup.targetId })
      result.restored = true
    } catch (error) { result.restoreError = String(error) }
    writeFileSync(path.join(output, "window-coverage.json"), JSON.stringify(result, null, 2)); ws.close()
  }
  return result
}
