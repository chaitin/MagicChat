type ImageRow = { y: number; height: number } & ({ fileId: string } | { fileIds: readonly string[] })

// 倒序列表中，单元格的 y 与滚动偏移都从最新一端计算。只跟踪已挂载的图片行。
export function createImageWindow(publish: (fileIds: ReadonlySet<string>) => void) {
  const rows = new Map<string, ImageRow>()
  let offset = 0
  let viewport = 0
  let current = new Set<string>()

  function update() {
    if (!rows.size && !current.size) return
    const start = offset - viewport
    const end = offset + 2 * viewport
    const next = new Set<string>()
    if (viewport > 0) {
      for (const row of rows.values()) {
        if (row.height > 0 && row.y < end && row.y + row.height > start) {
          for (const id of "fileIds" in row ? row.fileIds : [row.fileId]) next.add(id)
        }
      }
    }
    if (current.size === next.size && [...next].every(id => current.has(id))) return
    current = next
    publish(next)
  }

  return {
    viewport(height: number, y = offset) {
      viewport = height
      offset = Math.max(0, y)
      update()
    },
    measure(messageId: string, row: ImageRow) {
      rows.set(messageId, row)
      update()
    },
    remove(messageId: string) {
      if (rows.delete(messageId)) update()
    },
  }
}
