import { contextBridge, ipcRenderer } from "electron"

contextBridge.exposeInMainWorld("documentHost", {
  setDirty(dirty: boolean) {
    if (typeof dirty === "boolean") ipcRenderer.send("document-workspace:dirty", dirty)
  },
})
