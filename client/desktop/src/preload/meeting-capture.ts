import { contextBridge, ipcRenderer } from "electron"

// Dedicated bridge for the remote meeting page. Never expose general desktop IPC.
const channel = process.argv
  .find((argument) => argument.startsWith("--magicmeet-capture-channel="))
  ?.slice("--magicmeet-capture-channel=".length)
if (channel) {
  // Legacy pages do not supply window chrome. The host keeps controls until
  // the page declares its own chrome, including while a new document loads.
  window.addEventListener(
    "DOMContentLoaded",
    () => {
      const theme = process.argv
        .find((argument) => argument.startsWith("--magicmeet-theme="))
        ?.slice("--magicmeet-theme=".length)
      if (theme && ["light", "dark", "system"].includes(theme))
        document.documentElement.dataset.theme = theme
      document.documentElement.style?.setProperty(
        "--meeting-loading-delay",
        `${-(Date.now() % 800)}ms`,
      )
      const controls = document.createElement("header")
      controls.id = "magicchat-meeting-window-controls"
      controls.setAttribute("aria-label", "会议窗口控件")
      const title = document.createElement("span")
      title.textContent = "会议"
      controls.append(title)
      for (const [action, label, glyph] of [
        ["minimize", "最小化窗口", "−"],
        ["maximize", "放大或还原窗口", "□"],
        ["close", "关闭会议窗口", "×"],
      ]) {
        const button = document.createElement("button")
        button.type = "button"
        button.textContent = glyph!
        button.setAttribute("aria-label", label!)
        button.title = label!
        button.addEventListener("click", () => {
          void ipcRenderer.invoke(channel + ":window", action).catch(() => {
            title.textContent = "窗口操作失败，请重试"
          })
        })
        controls.append(button)
      }
      const update = () => {
        const hosted = document.documentElement.classList.contains("mm-desktop-host")
        controls.hidden = hosted
        if (
          document.documentElement.classList.contains("magicchat-host-window-controls") === hosted
        )
          document.documentElement.classList.toggle("magicchat-host-window-controls", !hosted)
      }
      document.documentElement.append(controls)
      const observer = new MutationObserver(update)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
      // Avoid observing our own class update indefinitely.
      update()
      window.addEventListener("unload", () => observer.disconnect(), { once: true })
    },
    { once: true },
  )
  contextBridge.exposeInMainWorld("magicMeetWindow", {
    setMini: (mini: boolean) => ipcRenderer.invoke(channel + ":presentation", mini),
    control: (action: "minimize" | "maximize" | "close") =>
      ipcRenderer.invoke(channel + ":window", action),
    move: (gesture: { phase: "start" | "move" | "end"; x: number; y: number }) =>
      ipcRenderer.invoke(channel + ":move", gesture),
  })
  contextBridge.exposeInMainWorld("magicMeetScreenCapture", {
    native: process.argv.includes("--magicmeet-native-picker=true"),
    setMode: (mode: "native" | "preview") => ipcRenderer.invoke(channel, mode),
    cancel: () => ipcRenderer.invoke(channel, "cancel"),
  })
}
