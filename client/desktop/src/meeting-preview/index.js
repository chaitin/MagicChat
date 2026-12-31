const grid = document.querySelector(".grid")
const indices = new WeakMap()

async function loadPreview(preview) {
  const bytes = await window.meetingPreview.loadThumbnail(indices.get(preview))
  if (!bytes?.byteLength) return

  const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }))
  const image = document.createElement("img")
  image.alt = ""
  image.decoding = "async"
  const release = () => URL.revokeObjectURL(url)
  image.onload = image.onerror = release
  image.src = url
  preview.append(image)
}

const observer = new IntersectionObserver(
  (entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue
      observer.unobserve(target)
      void loadPreview(target).catch(() => {})
    }
  },
  { root: grid },
)

async function displaySources() {
  const sources = await window.meetingPreview.loadSources()
  const cards = document.createDocumentFragment()
  for (const [index, { id, name }] of sources.entries()) {
    const card = document.createElement("a")
    card.className = "source"
    card.href = "magicmeet-picker://select?id=" + encodeURIComponent(id)
    const preview = document.createElement("span")
    preview.className = "preview"
    indices.set(preview, index)
    observer.observe(preview)
    const label = document.createElement("span")
    label.className = "name"
    label.textContent = name
    card.append(preview, label)
    cards.append(card)
  }
  grid.append(cards)
}

void displaySources().catch(() => {
  grid.textContent = "无法加载共享列表，请关闭后重试。"
})
