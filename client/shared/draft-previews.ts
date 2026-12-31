import { draftPreview } from "./conversation-preview.ts"

type Store = {
  list(): Promise<Record<string, unknown>>
  get(id: string): Promise<unknown>
}

// 单项更新和清空优先于迟到的初值；关闭后不发布旧账号的草稿。
export function observeDraftPreviews(
  store: Store,
  publish: (previews: ReadonlyMap<string, string>) => void,
) {
  let live = true
  let previews = new Map<string, string>()
  let changedDuringLoad: Set<string> | undefined = new Set()
  const reads = new Map<string, symbol>()

  async function update(id: string) {
    if (!live) return
    changedDuringLoad?.add(id)
    const token = Symbol()
    reads.set(id, token)
    const draft = await store.get(id).catch(() => null)
    if (!live || reads.get(id) !== token) return
    reads.delete(id)
    const text = draftPreview(draft)
    if ((previews.get(id) ?? "") === text) return
    previews = new Map(previews)
    if (text) previews.set(id, text)
    else previews.delete(id)
    publish(previews)
  }

  // 调用方在当前轮次接好 draft.changed 订阅后再读取初值。
  void Promise.resolve()
    .then(() => (live ? store.list() : {}))
    .catch(() => ({}))
    .then((drafts) => {
      if (!live) return
      const initial = new Map(previews)
      for (const [id, draft] of Object.entries(drafts)) {
        if (changedDuringLoad?.has(id)) continue
        const text = draftPreview(draft)
        if (text) initial.set(id, text)
      }
      changedDuringLoad = undefined
      if (initial.size !== previews.size) {
        previews = initial
        publish(previews)
      }
    })
  return {
    update,
    close() {
      live = false
    },
  }
}
