import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AuthError,
  serverTarget,
  nativeSession,
  userID,
  type SignedIn,
  type AuthUser,
} from '../auth/index.js'
import { accountKey } from '../common/protocol.js'

/** 由桌面主进程注入，例如 Electron 的 safeStorage。禁止明文后备。 */
export interface SafeStorage {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptString(value: string): Uint8Array
  decryptString(data: Buffer): string
}
export type Account = Omit<SignedIn, 'session'> & { key: string; lastUsedAt: number }
export type RecordWithSession = SignedIn & { key: string; lastUsedAt: number }
export function publicAccount(record: RecordWithSession): Account {
  const { serverId, serverUrl, userId, user, key, lastUsedAt } = record
  return { serverId, serverUrl, userId, user: { ...user }, key, lastUsedAt }
}
const validKey = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
export function accountStore(directory: string, storage: SafeStorage) {
  const folder = join(directory, 'sessions')
  function check() {
    if (
      !storage?.isEncryptionAvailable() ||
      (process.platform === 'linux' && storage.getSelectedStorageBackend?.() === 'basic_text')
    )
      throw new AuthError('secure_storage_unavailable')
  }
  function path(key: string) {
    if (!validKey(key)) throw new AuthError('invalid_account')
    return join(folder, key + '.session')
  }
  async function save(record: RecordWithSession) {
    check()
    const dest = path(record.key),
      temporary = join(folder, randomUUID() + '.tmp')
    try {
      const encrypted = storage.encryptString(JSON.stringify(record))
      if (!encrypted.byteLength) throw new AuthError('storage')
      await mkdir(folder, { recursive: true, mode: 0o700 })
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile(encrypted)
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(temporary, dest)
    } catch {
      await rm(temporary, { force: true }).catch(() => {})
      throw new AuthError('storage')
    }
  }
  async function load(key: string): Promise<RecordWithSession> {
    check()
    const file = path(key)
    let raw
    try {
      raw = JSON.parse(storage.decryptString(await readFile(file)))
    } catch (e) {
      throw new AuthError((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'account_not_found' : 'storage')
    }
    const target = { ...serverTarget(raw), userId: userID(raw.userId) }
    // 即使密文被错放到别的账号目录，也不能拿其中的凭据打开该账号。
    if (
      raw.key !== key ||
      (await accountKey(target)) !== key ||
      raw.user?.id !== target.userId ||
      !Number.isSafeInteger(raw.lastUsedAt)
    )
      throw new AuthError('account_mismatch')
    const { id, name, email, avatar, nickname, phone } = raw.user
    const user: AuthUser = { id, name, email, avatar, nickname, phone }
    if (Object.values(user).some((value) => typeof value !== 'string')) throw new AuthError('storage')
    return { ...target, user, key, lastUsedAt: raw.lastUsedAt, session: nativeSession(raw.session, true) }
  }
  async function list() {
    check()
    let files: string[]
    try {
      files = await readdir(folder)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new AuthError('storage')
    }
    const accounts: Account[] = []
    for (const file of files) {
      if (!file.endsWith('.session') || !validKey(file.slice(0, -8))) continue
      try {
        accounts.push(publicAccount(await load(file.slice(0, -8))))
      } catch (e) {
        if (!(e instanceof AuthError && e.code === 'account_not_found')) throw e
      }
    }
    return accounts.sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.key.localeCompare(b.key))
  }
  async function remove(key: string) {
    const file = path(key)
    try {
      await rm(file, { force: true })
    } catch {
      throw new AuthError('storage')
    }
  }
  return { check, list, load, save, remove }
}
