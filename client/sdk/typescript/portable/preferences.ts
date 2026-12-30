// 纯存储协议，登录前可用。实例级队列只串行化同一键，不阻塞其他服务器和账号。
export interface PreferenceBackend {
  getItem(key: string): string | null | Promise<string | null>
  setItem(key: string, value: string): void | Promise<void>
  removeItem(key: string): void | Promise<void>
}
export type PreferenceValue =
  | string
  | number
  | boolean
  | null
  | PreferenceValue[]
  | { [key: string]: PreferenceValue }
const prefix = 'magicchat:preferences:v1:'
// 旧字符串接口仅用于历史键。所有版本的分区键都必须经过作用域校验和序列化。
export function legacyPreferenceKey(key: string) {
  if (checkKey(key).startsWith('magicchat:preferences:')) throw Error('reserved_preference_key')
  return key
}
function checkKey(key: string) {
  if (typeof key !== 'string' || !key.trim() || key.length > 1024 || key.includes(String.fromCharCode(0)))
    throw Error('invalid_preference_key')
  return key
}
function encode(value: PreferenceValue) {
  const raw = JSON.stringify({ version: 1, value }, (_, v) => {
    if (
      v === undefined ||
      typeof v === 'function' ||
      typeof v === 'symbol' ||
      (typeof v === 'number' && !Number.isFinite(v))
    )
      throw Error('invalid_preference')
    return v
  })
  if (raw.length > 1024 * 1024) throw Error('preference_too_large')
  return raw
}
function decode(raw: string | null): PreferenceValue | undefined {
  if (raw === null) return undefined
  const envelope = JSON.parse(raw)
  if (envelope?.version !== 1 || !Object.hasOwn(envelope, 'value')) throw Error('invalid_preference')
  return envelope.value
}

export function createPreferences(host: PreferenceBackend) {
  const writes = new Map<string, Promise<void>>()
  function ordered<T>(key: string, work: () => T | Promise<T>) {
    const previous = writes.get(key) ?? Promise.resolve()
    const next = previous.then(work)
    const done = () => {
      if (writes.get(key) === tail) writes.delete(key)
    }
    const tail = next.then(done, done)
    writes.set(key, tail)
    return next
  }
  function scope(kind: 'app' | 'account' | 'server', id: string) {
    const path = (key: string) => prefix + JSON.stringify([kind, id, checkKey(key)])
    return {
      async get(key: string) {
        const k = path(key)
        return decode(await ordered(k, () => host.getItem(k)))
      },
      async set(key: string, value: PreferenceValue) {
        const k = path(key),
          raw = encode(value)
        await ordered(k, () => host.setItem(k, raw))
      },
      async remove(key: string) {
        const k = path(key)
        await ordered(k, () => host.removeItem(k))
      },
    }
  }
  // 已发布的偏好（例如服务器目录）保持原键和字节格式，不修改安全存储或访问新分区。
  const strings = {
    async getItem(k: string) {
      return ordered(legacyPreferenceKey(k), () => host.getItem(k))
    },
    async setItem(k: string, v: string) {
      await ordered(legacyPreferenceKey(k), () => host.setItem(k, v))
    },
    async removeItem(k: string) {
      await ordered(legacyPreferenceKey(k), () => host.removeItem(k))
    },
  }
  return {
    app: scope('app', ''),
    server: (id: string) => scope('server', checkKey(id)),
    account: (key: string) => scope('account', checkKey(key)),
    strings,
  }
}
export type Preferences = ReturnType<typeof createPreferences>
