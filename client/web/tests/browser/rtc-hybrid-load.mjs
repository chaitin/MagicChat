import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs"
import path from "node:path"
import { rtcWindowCommand } from "./rtc-window-command.mjs"
import { observeRtcCleanup } from "./rtc-cleanup-observer.mjs"
import { observeRtcPresentation } from "./rtc-presentation-observer.mjs"

const base = process.env.RTC_BROWSER_URL ?? "http://127.0.0.1:17470"
assert.equal(new URL(base).hostname, "127.0.0.1")
const members = Number(process.env.RTC_LOAD_MEMBERS ?? 2)
const quality = process.env.RTC_LOAD_QUALITY ?? "360p"
const steady = Number(process.env.RTC_LOAD_SECONDS ?? 60)
const warmup = Number(process.env.RTC_LOAD_WARMUP ?? 10)
const postLeave = Number(process.env.RTC_LOAD_POST_LEAVE_SECONDS ?? 0)
const joinTimeout = Number(process.env.RTC_LOAD_JOIN_TIMEOUT_SECONDS ?? 120)
const layoutRemoteVideos = Number(process.env.RTC_LOAD_LAYOUT_REMOTE_VIDEOS ?? 8)
const audioOnly = process.env.RTC_LOAD_AUDIO_ONLY === "true"
const remoteVideoCount = audioOnly ? 0 : Math.min(members - 1, process.env.RTC_LOAD_VIDEO_PROFILE === "layout" ? layoutRemoteVideos : 4)
assert.ok([8, 9].includes(layoutRemoteVideos))
assert.ok(Number.isInteger(members) && members >= 2 && members <= 100)
assert.ok(["360p", "720p"].includes(quality))
assert.ok(Number.isInteger(steady) && steady >= 5 && steady <= 3600)
assert.ok(Number.isInteger(warmup) && warmup >= 0 && warmup <= 300)
assert.ok(Number.isInteger(joinTimeout) && joinTimeout >= 30 && joinTimeout <= 300)
assert.ok(process.env.RTC_LOAD_OUTPUT && process.env.RTC_CALIBRATION_VIDEO)
const output = path.resolve(process.env.RTC_LOAD_OUTPUT)
mkdirSync(output, { recursive: true })
const session = execFileSync(
  "agent-browser",
  ["session", "id", "--scope", "worktree", "--prefix", "rtc-hybrid"],
  { encoding: "utf8" }
).trim()
const raw = (...args) =>
  execFileSync("agent-browser", ["--session", session, ...args], {
    encoding: "utf8",
    timeout: 45000,
    maxBuffer: 64 * 1024 * 1024,
  }).trim()
const run = rtcWindowCommand(raw)
const evaluate = (source) => {
  const tabs = JSON.parse(raw("tab", "--json")).data.tabs
  const popup = tabs.find(tab => tab.url === "about:blank" && /会议/.test(tab.title))
  if (popup) {
    // Read the media owner's same-origin globals through its visible popup.
    // Switching focus to the opener can throttle presentation in the meeting.
    if (!popup.active) raw("tab", popup.tabId)
    raw("tab", "keep", "live")
    return JSON.parse(raw("eval", "-b", Buffer.from(`window.opener.eval(${JSON.stringify(source)})`).toString("base64")))
  }
  const main = tabs.find((tab) => tab.url.includes("/tests/browser/rtc.html"))
  assert.ok(main, "media owner window missing")
  if (!main.active) raw("tab", main.tabId)
  raw("tab", "keep", "live")
  return JSON.parse(raw("eval", "-b", Buffer.from(source).toString("base64")))
}
const meeting = (source) => {
  const popup = JSON.parse(raw("tab", "--json")).data.tabs.find(
    (tab) => tab.url === "about:blank" && /会议/.test(tab.title)
  )
  assert.ok(popup, "meeting window missing")
  if (!popup.active) raw("tab", popup.tabId)
  raw("tab", "keep", "live")
  return JSON.parse(raw("eval", "-b", Buffer.from(source).toString("base64")))
}
const event = (phase, fields = {}) => {
  const value = {
    phase,
    utc: new Date().toISOString(),
    members,
    quality,
    ...fields,
  }
  appendFileSync(
    path.join(output, "events.jsonl"),
    JSON.stringify(value) + "\n"
  )
  console.log(JSON.stringify(value))
}
const click = (name) => {
  run(
    "wait",
    "--fn",
    `Array.from(document.querySelectorAll('button')).some(b=>(b.getAttribute('aria-label')===${JSON.stringify(name)}||b.textContent.trim()===${JSON.stringify(name)})&&!b.disabled&&b.checkVisibility())`
  )
  run("find", "role", "button", "click", "--name", name, "--exact")
}
const api = async (endpoint, body) => {
  const response = await fetch(
    `${base}/__rtc-test/${endpoint}`,
    {
      signal: AbortSignal.timeout(endpoint === "bots/start" ? joinTimeout * 1000 : 30000),
      ...(body === undefined ? {} : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
    }
  )
  assert.ok(
    response.ok,
    `${endpoint}: HTTP ${response.status}: ${response.ok ? "" : await response.text()}`
  )
  return response.status === 204 ? null : response.json()
}
const headed = process.env.RTC_LOAD_HEADED === "true"
const profileBrowser = process.env.RTC_LOAD_PROFILE_BROWSER === "true"
let profiling = false
const flags = [
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
  `--use-file-for-fake-video-capture=${path.resolve(process.env.RTC_CALIBRATION_VIDEO)}`,
]
let stopped = false
process.once("SIGTERM", () => {
  try {
    raw("close")
  } catch {}
  process.exit(143)
})
try {
  event("open", {headed})
  raw(
    ...(headed ? ["--headed"] : []),
    ...(process.env.RTC_LOAD_BROWSER_EXECUTABLE ? ["--executable-path",process.env.RTC_LOAD_BROWSER_EXECUTABLE] : []),
    "--args",
    flags.join(","),
    "--idle-timeout", "2h",
    "open",
    `${base}/tests/browser/rtc.html?user=alice&observeAudio=true`
  )
  raw("tab", "keep", "live")
  run("wait", "--text", "私聊")
  run("click", audioOnly ? '[aria-label="群聊"] button[aria-label="语音通话"]' : '[aria-label="群聊"] button[aria-label="视频会议"]')
  if (!audioOnly) click("切换摄像头")
  click("切换麦克风")
  if (!audioOnly) run("wait", "--fn", "Boolean(document.querySelector('[aria-label=摄像头清晰度]:not(:disabled)'))")
  if (!audioOnly) run("select", '[aria-label="摄像头清晰度"]', quality)
  run("wait", "--fn", "Number(document.documentElement.dataset.rtcSnapshot ?? 0) > 0")
  const sessionId = evaluate("document.documentElement.dataset.rtcSessionId")
  event("joining-bots")
  const profile = await api("bots/start", {
    session_id: sessionId,
    members,
    quality,
  })
  event("bots-joined", { bots: profile.bots })
  if (!audioOnly && process.env.RTC_LOAD_VIDEO_PROFILE === "layout" && layoutRemoteVideos === 9) {
    assert.ok(members >= 18, "full remote page needs at least 18 members")
    click("下一页")
  }
  writeFileSync(
    path.join(output, "profile.json"),
    JSON.stringify(profile, null, 2)
  )
  if (audioOnly) {
    run("wait", "--fn", "Array.from(document.querySelectorAll('audio')).some(e => !e.paused && e.readyState >= 2)")
    assert.equal(meeting("document.querySelectorAll('video').length"), 0, "voice meeting has video elements")
  } else {
  run(
    "wait",
    "--fn",
    `Array.from(document.querySelectorAll('video')).filter(e=>e.videoWidth>0&&e.getVideoPlaybackQuality().totalVideoFrames>5).length>=${Math.min(members, 9)}`
  )
  }
  event("warmup", { seconds: warmup })
  if(!audioOnly && process.env.RTC_LOAD_CAPTURE_PLAYBACK === "true") {
    const observations=[];
    for(let index=0;index<2;index++) {
      observations.push(meeting(`({utc:new Date().toISOString(),visibility:document.visibilityState,videos:[...document.querySelectorAll('video')].map(v=>({label:v.getAttribute('aria-label'),paused:v.paused,readyState:v.readyState,width:v.videoWidth,height:v.videoHeight,currentTime:v.currentTime,frames:v.getVideoPlaybackQuality().totalVideoFrames,dropped:v.getVideoPlaybackQuality().droppedVideoFrames,visible:v.checkVisibility(),rect:{width:v.getBoundingClientRect().width,height:v.getBoundingClientRect().height}}))})`));
      raw("screenshot",path.join(output,`playback-${index+1}.png`));
      if(index===0) await new Promise(resolve=>setTimeout(resolve,2000));
    }
    writeFileSync(path.join(output,"playback-evidence.json"),JSON.stringify(observations,null,2));
    event("playback-captured");
  }
  await new Promise((resolve) => setTimeout(resolve, warmup * 1000))
  const audioPlaybackBefore = audioOnly ? evaluate("[...document.querySelectorAll('audio')].map(e=>({time:e.currentTime,paused:e.paused,readyState:e.readyState}))") : []
  const before = {utc:new Date().toISOString(), ...await api("bots/stats")}
  assert.equal(before.connected_bots, members - 1)
  writeFileSync(path.join(output, "bots-before.json"), JSON.stringify(before))
  for (const bot of before.bots) {
    const tracks = Object.values(bot.video_packets_by_track ?? {})
    assert.equal(tracks.length, remoteVideoCount, "robot missing live video tracks before steady")
    assert.ok(tracks.every((packets) => packets > 0), "robot video track has never received RTP")
  }
  // RTC stats stay in the opener; the actual video elements live in its popup.
  const steadyDeadline = evaluate(`(() => {
    window.rtcLoadSamples = []; window.rtcLoadStatsBusy = false;
    window.rtcLoadEndUTC = Date.now() + ${steady} * 1000;
    window.rtcLoadTimer = setInterval(async () => {
      if (Date.now() >= window.rtcLoadEndUTC) { clearInterval(window.rtcLoadTimer); return; }
      if (window.rtcLoadStatsBusy) return;
      window.rtcLoadStatsBusy = true;
      try {
        const sample = await window.rtcTestStats();
        if (Date.parse(sample.utc) < window.rtcLoadEndUTC) window.rtcLoadSamples.push(sample);
      }
      finally { window.rtcLoadStatsBusy = false; }
    }, 1000); return window.rtcLoadEndUTC;
  })()`)
  meeting(`(() => {
    window.rtcLoadFrames = [];
    window.rtcLoadDeadline = ${steadyDeadline};
      window.rtcLoadRendering = {longTasks:[], droppedLongTaskEntries:0, raf:[], visible:document.visibilityState, browser:navigator.userAgent};
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      window.rtcLoadLongTasks = new PerformanceObserver(list => {
        for(const entry of list.getEntries()) {
          if(window.rtcLoadRendering.longTasks.length < 2000)
            window.rtcLoadRendering.longTasks.push({start:entry.startTime,duration:entry.duration});
          else window.rtcLoadRendering.droppedLongTaskEntries++;
        }
      });
      window.rtcLoadLongTasks.observe({type:'longtask'});
    }
    let lastRaf=null, rafStart=null, rafCount=0, rafMaxGap=0;
    const raf = now => {
      if(lastRaf!==null) rafMaxGap=Math.max(rafMaxGap,now-lastRaf);
      if(rafStart===null) rafStart=now;
      lastRaf=now; rafCount++;
      if(now-rafStart>=1000) {
        window.rtcLoadRendering.raf.push({now,elapsed:now-rafStart,count:rafCount,maxGap:rafMaxGap});
        rafStart=now;rafCount=0;rafMaxGap=0;
      }
      if(Date.now()<window.rtcLoadDeadline) requestAnimationFrame(raf);
    };
    requestAnimationFrame(raf);
    window.rtcLoadPresentation = (${observeRtcPresentation.toString()})(document, window.rtcLoadDeadline);
    window.rtcLoadFrames = window.rtcLoadPresentation.rows;
 return true;
  })()`)
  event("steady", { seconds: steady })
  if(profileBrowser) {
    raw("profiler", "start", "--categories", "toplevel,renderer.scheduler,cc,viz,benchmark");
    profiling=true;
    event("browser-profile-started");
  }
  const profileStopAt=Date.now()+15000;
  for (let second = 0; Date.now() < steadyDeadline; second++) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    if(profiling && Date.now()>=profileStopAt) {
      raw("profiler", "stop", path.join(output,"browser-rendering-trace.json"));
      profiling=false;
      event("browser-profile-stopped");
    }
    if (second % 5 === 0) {
      const heartbeat = evaluate("({utc:new Date().toISOString(),navigation:performance.timeOrigin,samples:window.rtcLoadSamples?.length,media:typeof window.rtcTestStats,peers:window.rtcLoadSamples?.at(-1)?.reports.filter(r=>r.type==='inbound-rtp'&&r.kind==='video').map(r=>({framesDecoded:r.framesDecoded,bytesReceived:r.bytesReceived})),session:document.documentElement.dataset.rtcSessionId})")
      appendFileSync(path.join(output,"heartbeat.jsonl"),JSON.stringify(heartbeat)+"\n")
      assert.ok(heartbeat.samples !== undefined, "media owner document was reloaded or discarded")
      const robots = await api("bots/stats")
      appendFileSync(
        path.join(output, "generator.jsonl"),
        JSON.stringify({ utc: new Date().toISOString(), ...robots }) + "\n"
      )
      assert.equal(robots.connected_bots, members - 1)
      assert.ok(
        robots.bots.every((bot) => bot.write_errors === 0),
        "robot media write errors"
      )
      for (const bot of robots.bots) {
        if (bot.video_subscriptions !== undefined) {
          assert.ok(bot.video_subscriptions >= remoteVideoCount, "robot missing expected video subscriptions")
          assert.ok(profile.audio_subscriptions === "active" ? bot.audio_subscriptions > 0 && bot.audio_subscriptions <= Math.min(members - 1, 16) : bot.audio_subscriptions >= members - 1, "robot audio subscriptions outside profile")
          assert.ok((audioOnly ? bot.received_video_packets === 0 && bot.video_frames === 0 : bot.received_video_packets > 0) && bot.received_audio_packets > 0, "robot media not arriving")
        }
      }
    }
  }
  evaluate("(() => { clearInterval(window.rtcLoadTimer); return true; })()")
  const samples = evaluate("window.rtcLoadSamples")
  writeFileSync(path.join(output, "capture-events.json"), JSON.stringify(evaluate("window.rtcTestCaptureEvents()"), null, 2))
  const audioEvents = evaluate("window.rtcTestAudioEvents()")
  writeFileSync(path.join(output, "audio-events.json"), JSON.stringify(audioEvents, null, 2))
  const frames = meeting("window.rtcLoadPresentation.finish()")
  const rendering = meeting("(() => {window.rtcLoadLongTasks?.disconnect();return window.rtcLoadRendering;})()")
  writeFileSync(path.join(output,"rendering.json"),JSON.stringify(rendering,null,2))
  const after = {utc:new Date().toISOString(), ...await api("bots/stats")}
  writeFileSync(
    path.join(output, `${quality}-alice.json`),
    JSON.stringify(
      {
        quality,
        user: "alice",
        members,
        mode: "hybrid-fixed-media-product-DUT",
        samples,
        presented: frames,
      },
      null,
      2
    )
  )
  writeFileSync(path.join(output, "bots-after.json"), JSON.stringify(after))
  const elapsed = (Date.parse(after.utc) - Date.parse(before.utc)) / 1000
  const robotRates = after.bots.map((bot, index) => ({bot:bot.bot, sent_fps:(bot.video_frames-before.bots[index].video_frames)/elapsed, sent_mbps:8e-6*(bot.video_bytes-before.bots[index].video_bytes)/elapsed, received_mbps:8e-6*(bot.received_bytes-before.bots[index].received_bytes)/elapsed, max_send_delay_ms:bot.max_send_delay_us/1000, write_errors:bot.write_errors}))
  writeFileSync(path.join(output,"generator-summary.json"),JSON.stringify({elapsed, bots:robotRates},null,2))
  // Keep all raw samples before validating. Aggregate receive counts can hide
  // one dead publisher when three other streams continue arriving.
  for (const bot of after.bots) {
    const old = before.bots.find((row) => row.bot === bot.bot)
    const tracks = Object.entries(bot.video_packets_by_track ?? {})
    assert.equal(tracks.length, remoteVideoCount, "robot video subscriptions changed during steady")
    assert.ok(tracks.every(([id, packets]) => packets > (old.video_packets_by_track[id] ?? packets)), "robot video stream stopped during steady")
  }
  if (audioOnly) {
    const playback = evaluate("[...document.querySelectorAll('audio')].map(e=>({time:e.currentTime,paused:e.paused,readyState:e.readyState}))")
    assert.ok(playback.some(e => !e.paused && e.time > 0), "no active audio playout")
    writeFileSync(path.join(output, "audio-playback.json"), JSON.stringify({before:audioPlaybackBefore,after:playback},null,2))
    assert.ok(samples.every(sample => sample.reports.every(r => r.kind !== "video" || !(r.bytesSent > 0 || r.bytesReceived > 0))), "unexpected video RTP in voice meeting")
    const audioIn = samples.flatMap(s => s.reports.filter(r => r.type === "inbound-rtp" && r.kind === "audio"))
    assert.ok(audioIn.some(r => r.totalAudioEnergy > 0), "no decoded audio energy")
    const elements = samples.map(s => s.mediaDiagnostics.audioElements)
    assert.ok(elements.every(n => Number.isFinite(n) && n <= 32), "audio playback elements accumulated beyond transition budget")
    assert.ok(playback.length <= 16, "audio playback elements did not converge to microphone budget")
    let eligibleIntervals = 0, audibleIntervals = 0
    for (let i = 1; i < samples.length; i++) {
      const old = samples[i-1], current = samples[i]
      const previous = new Map(old.reports.filter(r => r.type === "inbound-rtp" && r.kind === "audio").map(r => [r.trackIdentifier, r]))
      const subscribed = new Set((old.audioSubscriptions ?? []).filter(p => p.desired && p.subscribed).map(p => p.trackIdentifier))
      const desired = new Set((current.audioSubscriptions ?? []).filter(p => p.desired && p.subscribed).map(p => p.trackIdentifier))
      // SFU VAD includes a silent tail, so it cannot label each source's
      // ground-truth speech at 1 Hz. Check continuous room playout here;
      // source-level speech/DTX quality remains a separate report metric.
      eligibleIntervals++
      let audible = false
      for (const id of desired) {
        if (!id || !subscribed.has(id)) continue
        const a = previous.get(id), b = current.reports.find(r => r.type === "inbound-rtp" && r.kind === "audio" && r.trackIdentifier === id)
        if (!a || !b) continue
        if (b.totalAudioEnergy > a.totalAudioEnergy) audible = true
      }
      if (audible) audibleIntervals++
    }
    const sustainedCoverage = eligibleIntervals ? audibleIntervals / eligibleIntervals : 0
    assert.ok(after.bots.every(b => b.video_frames === 0 && b.received_video_packets === 0), "robot has video traffic")
    writeFileSync(path.join(output, "audio-only-validation.json"), JSON.stringify({no_video:true,decoded_audio:true, samples:samples.length, playback_elements_peak:Math.max(...elements), playback_elements_final:playback.length, eligible_speech_intervals:eligibleIntervals, sustained_speech_coverage:sustainedCoverage},null,2))
    assert.ok(eligibleIntervals > 0 && sustainedCoverage >= .9, "selected ongoing speech audio coverage below 90%")
  }
  const sentFrames = samples.map((sample) => sample.reports.filter((row) => row.type === "outbound-rtp" && row.kind === "video").reduce((total, row) => total + (row.framesEncoded ?? 0), 0))
  if (!audioOnly) assert.ok(sentFrames.length > 1 && sentFrames.at(-1) > sentFrames[0], "DUT video encoder stopped during steady")
  if (profile.audio_subscriptions === "active" && profile.audio_scene === "rotating-four" && steady >= 120) {
    const speakers = new Set(audioEvents.filter(event => event.event === "speakers").flatMap(event => event.speakers ?? []))
    assert.equal(speakers.size, members-1, "not every remote publisher was discovered as an active speaker")
    const audible = new Set(samples.flatMap(sample => (sample.audioSubscriptions ?? []).filter(pub => pub.speaking && pub.desired && pub.subscribed).map(pub => pub.identity)))
    // A subscription can complete just before a speaker stops, between the
    // 1 Hz getStats samples. Record that real overlap at SDK events too.
    // Only count overlaps in this steady window, never earlier warmup events.
    for (const event of audioEvents) {
      if (event.utc >= samples[0].utc && event.utc <= samples.at(-1).utc)
        for (const identity of event.subscribedSpeakers ?? []) audible.add(identity)
    }
    assert.equal(audible.size, members-1, "not every remote speaker gained an audio subscription")
    for (const bot of after.bots) {
      const old = before.bots.find(row => row.bot === bot.bot)
      const receiving = Object.entries(bot.audio_by_publisher ?? {}).filter(([publisher, value]) => value.packets > (old.audio_by_publisher?.[publisher]?.packets ?? 0))
      assert.equal(receiving.length, members-1, "robot did not receive every remote microphone during the rotation")
    }
  }
  const generatorValid = robotRates.every((bot) => (audioOnly || bot.sent_fps >= (process.env.RTC_LOAD_VIDEO_PROFILE === "layout" ? 14.5 : 27)) && bot.write_errors === 0)
  if (!generatorValid) event("invalid-generator", {reason:"media_send_rate_below_target", minFps:Math.min(...robotRates.map((bot)=>bot.sent_fps))})
  assert.ok(
    samples.length >= steady * 0.9,
    "RTC sample coverage below 90% in local probe"
  )
  const last = samples.at(-1)
  const incoming = last.reports.filter(
    (row) =>
      row.type === "inbound-rtp" &&
      row.kind === "video" &&
      row.framesDecoded > 0
  )
  assert.ok(
    incoming.length >= remoteVideoCount,
    "expected remote video decoders missing"
  )
  if (!audioOnly && process.env.RTC_LOAD_VIDEO_PROFILE === "layout") {
    const expectedMain = {"360p":[640,360],"720p":[1280,720]}[quality]
    const observed = {main:0,thumbnail:0,matchingMain:0,matchingThumbnail:0, codecs:[]}
    for (const sample of samples) {
      for (const subscription of sample.videoSubscriptions ?? []) {
        if (!subscription.subscribed || subscription.source !== "camera") continue
        const report = sample.reports.find(r => r.type === "inbound-rtp" && r.kind === "video" && r.trackIdentifier === subscription.trackIdentifier && r.framesDecoded > 0)
        const role = subscription.quality === 2 ? "main" : "thumbnail"
        const expected = role === "main" ? expectedMain : [320,180]
        observed[role]++
        if (report?.frameWidth === expected[0] && report?.frameHeight === expected[1]) observed[role === "main" ? "matchingMain" : "matchingThumbnail"]++
      }
    }
    observed.codecs = [...new Set(samples.flatMap(sample => sample.reports.filter(r => r.type === "codec" && r.mimeType?.startsWith("video/")).map(r => r.mimeType)))]
    writeFileSync(path.join(output,"layout-validation.json"),JSON.stringify(observed,null,2))
    assert.ok(observed.main > 0 && observed.matchingMain/observed.main >= .95,"main view failed target resolution")
    if (members > 2) assert.ok(observed.thumbnail > 0 && observed.matchingThumbnail/observed.thumbnail >= .95,"thumbnail failed target resolution")
  }
  if (process.env.RTC_LOAD_WINDOW_COVERAGE === "true") {
    event("window-coverage-start")
    const { runRtcWindowCoverage } = await import("./rtc-system-window-coverage.mjs")
    const coverage = await runRtcWindowCoverage({ raw, output, members, quality })
    event("window-coverage-end", { error: coverage.error, stages: coverage.stages.length })
  }
  event("end", { decodedTracks: incoming.length, samples: samples.length })
  click("结束会议")
  await api("bots/stop", {})
  stopped = true
  event("post-leave", {maxSeconds:postLeave || 15, policy:"until-clean-stable"})
  const observation = await observeRtcCleanup({
    readStatus: () => api("rtc-status"),
    readMedia: () => evaluate("window.rtcTestMedia()"),
    timeoutMs: (postLeave || 15) * 1000,
  })
  writeFileSync(path.join(output, "cleanup.json"), JSON.stringify(observation.status))
  writeFileSync(path.join(output, "cleanup-media.json"), JSON.stringify(observation.media))
  writeFileSync(path.join(output, "cleanup-observation.json"), JSON.stringify(observation))
  event("post-leave-complete", {completed:observation.completed, observedSeconds:observation.observed_seconds})
  assert.ok(observation.completed, "RTC cleanup did not stay complete within the observation budget")
  event(generatorValid ? "passed" : "invalid_environment")
  assert.ok(generatorValid, "generator could not maintain requested media supply rate")
} catch (error) {
  event("failed", { error: String(error) })
  try {
    const videos = meeting("[...document.querySelectorAll('video')].map(v=>({label:v.getAttribute('aria-label'),width:v.videoWidth,height:v.videoHeight,frames:v.getVideoPlaybackQuality().totalVideoFrames,paused:v.paused,rect:{x:v.getBoundingClientRect().x,y:v.getBoundingClientRect().y,width:v.getBoundingClientRect().width,height:v.getBoundingClientRect().height}}))")
    writeFileSync(path.join(output, "failure-videos.json"), JSON.stringify(videos, null, 2))
    writeFileSync(path.join(output, "failure-media.json"), JSON.stringify(evaluate("window.rtcTestMedia()"), null, 2))
  } catch {}
  try {
    writeFileSync(path.join(output, "bots-failed.json"), JSON.stringify({utc:new Date().toISOString(), ...await api("bots/stats")}))
  } catch {}
  // Keep the observed window when a live-media assertion fails mid-run.
  // The run remains failed; partial samples do not become a completed steady.
  try {
    const samples = evaluate("(() => { clearInterval(window.rtcLoadTimer); return window.rtcLoadSamples ?? []; })()")
    writeFileSync(path.join(output, "audio-events.json"), JSON.stringify(evaluate("window.rtcTestAudioEvents()"), null, 2))
    let presented = []
    try { presented = meeting("window.rtcLoadPresentation?.finish() ?? []") } catch {}
    if (samples.length) writeFileSync(
      path.join(output, `${quality}-alice.json`),
      JSON.stringify({ quality, user: "alice", members, mode: "hybrid-fixed-media-product-DUT", incomplete: true, error: String(error), samples, presented }, null, 2)
    )
  } catch {}
  try {
    writeFileSync(path.join(output, "failure.txt"), run("snapshot", "-i"))
  } catch {}
  throw error
} finally {
  if(profiling) {
    try {raw("profiler","stop",path.join(output,"browser-rendering-trace.json"))} catch {}
  }
  if (!stopped) {
    try {
      await api("bots/stop", {})
    } catch {}
  }
  try {
    raw("close")
  } catch {}
}
