export type StorageRow<Part extends string> = {
  label: string
  sizeBytes: number
  count?: number
  messages?: boolean
  clear?: Part
}

export type StorageUsage<Part extends string> = {
  rows: StorageRow<Part>[]
  totalBytes: number
  cacheBytes?: number
}

export type StorageAction<Part extends string> = { title: string; label: string; parts: readonly Part[] }

export type StorageService<Part extends string> = {
  note: string
  actions: StorageAction<Part>[]
  showClearingToast?: boolean
  readUsage: (signal?: AbortSignal) => Promise<StorageUsage<Part>>
  clear: (parts: readonly Part[]) => Promise<{ failed: Part[]; skipped?: number }>
}

export function formatStorageSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
