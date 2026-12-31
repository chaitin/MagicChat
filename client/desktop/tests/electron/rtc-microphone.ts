// Opt-in physical microphone test. Audio stays in memory and both peers are in
// this renderer; nothing is recorded or uploaded to a server.
import { createLocalAudioTrack, type LocalAudioTrack } from "livekit-client"

async function waitFor(check: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error("Timed out: " + label)
}
function requireResult(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

const button = document.querySelector<HTMLButtonElement>("#microphone-test")!
const output = document.querySelector<HTMLOutputElement>("#microphone-result")!
button.onclick = async () => {
  button.disabled = true
  output.dataset.state = "running"
  const observed: MediaStreamTrack[] = []
  let local: LocalAudioTrack | undefined
  const sender = new RTCPeerConnection({ iceServers: [] })
  const receiver = new RTCPeerConnection({ iceServers: [] })
  const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  try {
    // Observe real capture returned by the browser; stopping the preflight
    // must release every acquired track. The device API itself is not mocked.
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints)
      observed.push(...stream.getTracks())
      return stream
    }
    const preflight = await navigator.mediaDevices.getUserMedia({ audio: true })
    preflight.getTracks().forEach(track => track.stop())
    const preflightClosed =
      observed.length > 0 && observed.every((track) => track.readyState === "ended")
    requireResult(preflightClosed, "microphone preflight retained a live device track")
    local = await createLocalAudioTrack()
    requireResult(local.mediaStreamTrack.readyState === "live", "physical audio track is not live")
    requireResult(local.mediaStreamTrack.enabled, "physical audio track is disabled")
    requireResult(
      local.mediaStreamTrack.getSettings().deviceId,
      "audio track has no capture device",
    )
    sender.addTrack(local.mediaStreamTrack, new MediaStream([local.mediaStreamTrack]))
    let remote: MediaStreamTrack | undefined
    receiver.ontrack = (event) => {
      remote = event.track
    }
    await sender.setLocalDescription(await sender.createOffer())
    await waitFor(() => sender.iceGatheringState === "complete", "sender ICE gathering")
    await receiver.setRemoteDescription(sender.localDescription!)
    await receiver.setLocalDescription(await receiver.createAnswer())
    await waitFor(() => receiver.iceGatheringState === "complete", "receiver ICE gathering")
    await sender.setRemoteDescription(receiver.localDescription!)
    let receivedPackets = 0
    const audioPackets = async () => {
      const stats = await receiver.getStats()
      let packets = 0
      stats.forEach((item) => {
        if (item.type === "inbound-rtp" && item.kind === "audio")
          packets += item.packetsReceived ?? 0
      })
      return packets
    }
    await waitFor(async () => {
      receivedPackets = await audioPackets()
      return receivedPackets >= 10 && remote?.readyState === "live"
    }, "real microphone audio packets in local receiver")
    await local.mute()
    requireResult(
      local.isMuted && !local.mediaStreamTrack.enabled,
      "SDK mute did not disable audio",
    )
    await local.unmute()
    requireResult(
      !local.isMuted && local.mediaStreamTrack.enabled,
      "SDK unmute did not enable audio",
    )
    await waitFor(
      async () => (await audioPackets()) > receivedPackets + 10,
      "audio packets after unmute",
    )
    receivedPackets = await audioPackets()
    local.stop()
    const stopped = observed.every((track) => track.readyState === "ended")
    requireResult(stopped, "microphone remained live after stop")
    output.value = JSON.stringify({
      preflightClosed,
      captureLive: true,
      mutedDisabled: true,
      unmutedEnabled: true,
      receivedPackets,
      stopped,
    })
    output.dataset.state = "passed"
  } catch (error) {
    output.value = JSON.stringify({
      error: error instanceof Error ? error.name + ": " + error.message : String(error),
    })
    output.dataset.state = "failed"
  } finally {
    local?.stop()
    observed.forEach((track) => track.stop())
    navigator.mediaDevices.getUserMedia = getUserMedia
    sender.close()
    receiver.close()
  }
}
