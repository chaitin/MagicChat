import { meetingMediaExecutor } from './meeting-media.ts'
import { integrationError } from './integration-network.ts'
import type { Host, Channel } from '../typescript/common/channel.ts'
import type { Frame, IntegrationOperation } from './common/protocol.ts'
export type IntegrationTransport = (
  request: IntegrationOperation,
  signal: AbortSignal,
  context?: { cleanup: true },
) => Promise<unknown>
export type IntegrationWorker = {
  postMessage(frame: unknown): void
  terminate(): unknown
}

/** Frame delivery and I/O only. Business state belongs to the Core. */
export function integrationWorkerHost(
  open: (receive: (frame: Frame) => void, fail: () => void) => IntegrationWorker,
  request: IntegrationTransport,
): Host {
  return (_target, receive) =>
    new Promise<Channel>((resolve, reject) => {
      const abort = new AbortController()
      const cleanup = new AbortController()
      let stopping = false
      let closed = false
      const beginClose = () => {
        stopping = true
        abort.abort()
      }
      const media = meetingMediaExecutor((frame) => {
        if (!stopping && !closed) worker?.postMessage(frame)
      })
      let ready = false
      let worker: IntegrationWorker | undefined
      const fail = () => {
        if (closed) return
        closed = true
        beginClose()
        cleanup.abort()
        clearTimeout(startup)
        void media.close()
        receive({ t: 'fatal', error: 'worker_failure' })
        reject(new Error('worker_failure'))
        void worker?.terminate()
      }
      const startup = setTimeout(fail, 20000)
      try {
        worker = open((frame) => {
          if (closed) return
          if (frame.t === 'fatal') {
            fail()
            return
          }
          if (frame.t === 'ready') {
            ready = true
            clearTimeout(startup)
            resolve({
              bindMeetingMedia: media.bind,
              beginClose,
              post: (input) => {
                if (!closed) worker!.postMessage(input)
              },
              close: async () => {
                clearTimeout(startup)
                closed = true
                beginClose()
                cleanup.abort()
                let deadline: ReturnType<typeof setTimeout> | undefined
                try {
                  await Promise.race([
                    Promise.all([media.close(), Promise.resolve(worker!.terminate())]),
                    new Promise<never>((_resolve, reject) => {
                      deadline = setTimeout(
                        () => reject(Object.assign(Error('timeout'), { code: 'timeout' })),
                        5000,
                      )
                    }),
                  ])
                } finally {
                  clearTimeout(deadline)
                }
              },
            })
          } else if (
            frame.t === 'io' &&
            (frame.op === 'integration' || frame.op === 'meeting_media') &&
            ready
          ) {
            const allowed = () => !closed && (!stopping || frame.cleanup === true)
            const signal = frame.cleanup ? cleanup.signal : abort.signal
            void Promise.resolve()
              .then(() => {
                // Recheck at execution time: close may have started since the
                // worker posted this frame. Only Core cleanup effects survive.
                if (!allowed()) throw Object.assign(Error('closed'), { code: 'closed' })
                return frame.op === 'meeting_media'
                  ? media.execute(frame.args as Parameters<typeof media.execute>[0])
                  : request(
                      frame.args as IntegrationOperation,
                      signal,
                      frame.cleanup ? { cleanup: true } : undefined,
                    )
              })
              .then(
                (value) => {
                  if (allowed()) worker!.postMessage({ t: 'done', id: frame.id, value })
                },
                (error: unknown) => {
                  if (!closed)
                    worker!.postMessage({
                      t: 'done',
                      id: frame.id,
                      error: stopping && !frame.cleanup ? 'closed' : integrationError(error),
                    })
                },
              )
          } else receive(frame)
        }, fail)
      } catch {
        fail()
      }
    })
}
