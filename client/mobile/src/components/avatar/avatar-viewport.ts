// FlatList 会提前挂载屏外气泡。首屏测量完成就直接启动可见行的读取，滚动时只处理进出的行。
// 每行有独立的取消信号，同一成员的在途读取与本地文件由 SDK 头像加载器合并。
export function createAvatarViewport() {
  type Row = { start: () => () => void; stop?: () => void }
  const rows = new Map<string, Row>()
  let visible = new Set<string>()
  let active = false

  function enter(id: string) {
    const row = rows.get(id)
    if (row && !row.stop) row.stop = row.start()
  }
  function leave(id: string) {
    const row = rows.get(id)
    if (!row?.stop) return
    row.stop()
    row.stop = undefined
  }

  return {
    watch(id: string, start: Row["start"]) {
      const row = { start }
      leave(id)
      rows.set(id, row)
      if (active && visible.has(id)) enter(id)
      return () => {
        if (rows.get(id) !== row) return
        leave(id)
        rows.delete(id)
      }
    },
    update(next: Set<string>) {
      if (active) {
        // 先让新行接手，再释放旧行，连续两屏为同一个人时不重启下载。
        for (const id of next) if (!visible.has(id)) enter(id)
        for (const id of visible) if (!next.has(id)) leave(id)
      }
      visible = next
    },
    setActive(value: boolean) {
      if (active === value) return
      active = value
      for (const id of visible) (active ? enter : leave)(id)
    },
  }
}
