import type { Target } from '../common/protocol.js'
import type { SpeechTransport } from '../../typescript/portable/speech.js'
import { AuthError } from '../auth/types.js'

type Identify = (signal: AbortSignal) => Promise<{ userId: string }>

// 使用同一个受锁保护的认证 Worker，握手前后都不能把别的 Cookie 身份交给转写流。
export function webSpeech(target: Target, identify: Identify): SpeechTransport {
  return {
    open: () => new WebSocket(target.serverUrl.replace(/^http/, 'ws') + '/api/client/asr/realtime'),
    async verify(signal) {
      if ((await identify(signal)).userId !== target.userId) throw new AuthError('account_mismatch')
    },
  }
}
