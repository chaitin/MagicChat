import { createPreferences, legacyPreferenceKey } from '../../typescript/portable/preferences.ts'

// 首屏主题不能等待异步初始化；浏览器禁止存储时允许调用方继续使用内存状态。
export function createWebPreferences() {
  const backend = {
    getItem: (key: string) => window.localStorage.getItem(key),
    setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
    removeItem: (key: string) => window.localStorage.removeItem(key),
  }
  const sync = {
    getItem(key: string) {
      return backend.getItem(legacyPreferenceKey(key))
    },
    setItem(key: string, value: string) {
      backend.setItem(legacyPreferenceKey(key), value)
    },
    removeItem(key: string) {
      backend.removeItem(legacyPreferenceKey(key))
    },
    watch(key: string, notify: (value: string | null) => void) {
      legacyPreferenceKey(key)
      const changed = (event: StorageEvent) => {
        if (event.key === key && event.storageArea === window.localStorage) notify(event.newValue)
      }
      window.addEventListener('storage', changed)
      return () => window.removeEventListener('storage', changed)
    },
  }
  return { ...createPreferences(backend), sync }
}
