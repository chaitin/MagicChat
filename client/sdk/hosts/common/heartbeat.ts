const interval = 10_000
const timeout = 25_000

// 只绑定聊天套接字，不干扰语音流。桌面 ws 自动回 Pong，浏览器不暴露控制帧。
type Socket = WebSocket & {
  on?: (event: 'ping', fn: () => void) => void
  off?: (event: 'ping', fn: () => void) => void
}

export function monitorSocket(socket: Socket, lost: () => void) {
  let timer: ReturnType<typeof setTimeout>
  let stopped = false
  let serial = 0
  function expire() {
    if (!stopped) lost()
  }
  function probe() {
    if (stopped) return
    // Worker 在后台可能暂停计时；从实际发出探测开始等应答，不追补错过的计时周期。
    timer = setTimeout(expire, timeout - interval)
    if (socket.readyState !== 1 || socket.bufferedAmount > 65536) return
    try {
      socket.send(JSON.stringify({ v: 2, kind: 'request', id: 'ping-' + ++serial, method: 'system.ping' }))
    } catch {
      expire()
    }
  }
  function received() {
    if (stopped) return
    clearTimeout(timer)
    timer = socket.on ? setTimeout(expire, timeout) : setTimeout(probe, interval)
  }
  socket.on?.('ping', received)
  // 也覆盖浏览器握手卡住、没有 open/error/close 的情况。
  timer = setTimeout(expire, timeout)
  return {
    received,
    stop() {
      stopped = true
      clearTimeout(timer)
      socket.off?.('ping', received)
    },
  }
}
