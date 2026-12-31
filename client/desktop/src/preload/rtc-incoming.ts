import { contextBridge, ipcRenderer } from "electron"
// Sandboxed preloads cannot require relative Rollup chunks. Keep this tiny
// bridge self-contained; it intentionally exposes no general desktop APIs.
const channels = {
  incomingAction: "desktop-next:v1:rtc-incoming-action",
  incomingState: "desktop-next:v1:rtc-incoming-state",
  incomingReady: "desktop-next:v1:rtc-incoming-ready",
}
contextBridge.exposeInMainWorld("rtcIncoming", {
  action: (value: "accept" | "reject" | "open") => ipcRenderer.send(channels.incomingAction, value),
  listen: (callback: (value: unknown) => void) => {
    ipcRenderer.on(channels.incomingState, (_event, value) => callback(value))
    ipcRenderer.send(channels.incomingReady)
  },
})
