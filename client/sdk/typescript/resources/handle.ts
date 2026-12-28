/** 对本地副本的一次引用。释放是幂等的；失去账号或业务权限仍可使副本失效。 */
export interface ResourceHandle<ReleaseOptions = never> {
  readonly localUri: string
  readonly sizeBytes: number
  readonly contentType?: string
  release(options?: ReleaseOptions): Promise<void>
}

type Resource = Pick<ResourceHandle, 'localUri' | 'sizeBytes'>
const files = new WeakMap<
  object,
  { uri: string; sizeBytes: number; account: AbortSignal; released: AbortSignal }
>()
export function desktopLease(resource: ResourceHandle) {
  return files.get(resource)
}

export function holdResource<T extends Resource, O = never>(
  value: T,
  lifetime: AbortSignal,
  release: (options?: O) => Promise<void>,
): T & ResourceHandle<O> {
  let task: Promise<void> | undefined
  const released = new AbortController()
  const handle = {
    ...value,
    release(options?: O) {
      if (task) return task
      released.abort()
      files.delete(handle)
      if (lifetime.aborted) return Promise.resolve()
      task = release(options).catch((error) => {
        task = undefined
        throw error
      })
      return task
    },
  }
  if (value.localUri?.startsWith('file:'))
    files.set(handle, {
      uri: value.localUri,
      sizeBytes: value.sizeBytes,
      account: lifetime,
      released: released.signal,
    })
  return handle
}
