// AudioContext 负责重采样和单声道混合，每 100 ms 交付一帧 16 kHz PCM16LE。
class VoicePCM extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new DataView(new ArrayBuffer(3200))
    this.offset = 0
    this.done = false
    this.port.onmessage = () => {
      this.done = true
      this.flush()
      this.port.postMessage(null)
    }
  }

  flush() {
    if (!this.offset) return
    const bytes = this.frame.buffer.slice(0, this.offset)
    this.port.postMessage(bytes, [bytes])
    this.offset = 0
  }

  process(inputs) {
    if (this.done) return false
    const samples = inputs[0]?.[0]
    if (!samples) return true
    for (const sample of samples) {
      const value = Math.max(-1, Math.min(1, sample))
      this.frame.setInt16(this.offset, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      this.offset += 2
      if (this.offset === this.frame.byteLength) this.flush()
    }
    return true
  }
}

registerProcessor("voice-pcm", VoicePCM)
