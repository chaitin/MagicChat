import { contextBridge, ipcRenderer } from "electron"

// The handler is scoped to the picker WebContents and checks its main frame.
contextBridge.exposeInMainWorld("meetingPreview", {
  loadSources: () => ipcRenderer.invoke("meeting-preview:load"),
  loadThumbnail: (index: number) => ipcRenderer.invoke("meeting-preview:load", index),
})
