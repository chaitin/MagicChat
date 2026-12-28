import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createPreferences } from '../../typescript/portable/preferences.js'

/** 在应用主进程创建一个实例。仅保存非敏感偏好，每个键独立原子替换。 */
export function createDesktopPreferences(directory: string) {
  const root = join(directory, 'preferences')
  const path = (key: string) => join(root, createHash('sha256').update(key).digest('hex') + '.json')
  return createPreferences({
    async getItem(key) {
      try {
        return await readFile(path(key), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    async setItem(key, value) {
      await mkdir(root, { recursive: true, mode: 0o700 })
      const temporary = join(root, randomUUID() + '.tmp')
      try {
        await writeFile(temporary, value, { flag: 'wx', mode: 0o600, flush: true })
        await rename(temporary, path(key))
      } finally {
        await rm(temporary, { force: true })
      }
    },
    async removeItem(key) {
      await rm(path(key), { force: true })
    },
  })
}
