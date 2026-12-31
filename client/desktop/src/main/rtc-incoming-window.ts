import { BrowserWindow, ipcMain } from "electron"
import {
  RTC_SYSTEM_CHANNELS as channels,
  type DesktopRTCAction,
  type DesktopRTCIncoming,
} from "../shared/rtc-system"

export function createRTCIncomingWindow(
  preload: string,
  call: DesktopRTCIncoming,
  action: (value: DesktopRTCAction["action"]) => void,
  closed: () => void,
) {
  const window = new BrowserWindow({
    width: 360,
    height: 250,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    show: false,
    title: "即应来电",
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })
  const trusted = (event: Electron.IpcMainEvent) =>
    event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
  const ready = (event: Electron.IpcMainEvent) => {
    if (trusted(event)) window.webContents.send(channels.incomingState, call)
  }
  const clicked = (event: Electron.IpcMainEvent, value: unknown) => {
    if (trusted(event) && (value === "accept" || value === "reject" || value === "open"))
      action(value)
  }
  ipcMain.on(channels.incomingReady, ready)
  ipcMain.on(channels.incomingAction, clicked)
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  window.webContents.on("will-navigate", (event) => event.preventDefault())
  window.once("closed", () => {
    ipcMain.removeListener(channels.incomingReady, ready)
    ipcMain.removeListener(channels.incomingAction, clicked)
    closed()
  })
  window.once("ready-to-show", () => window.showInactive())
  window.removeMenu()
  void window
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    .catch(() => window.close())
  return window
}
const html = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><title>即应来电</title><style>
*{box-sizing:border-box}body{font:14px/1.5 system-ui;margin:0;padding:24px;text-align:center;background:Canvas;color:CanvasText;color-scheme:light dark}
.kind{margin:0 0 6px;color:GrayText;font-size:12px}h1{font-size:20px;line-height:1.4;margin:0 0 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}p{margin:0;color:GrayText}
button{font:inherit;min-height:44px;padding:10px 24px;border:0;border-radius:22px;cursor:pointer;transition:opacity .15s,transform .15s}button:hover{filter:brightness(.95)}button:active{transform:scale(.97)}button:focus-visible{outline:2px solid Highlight;outline-offset:3px}button:disabled{opacity:.55;cursor:default}
nav{display:flex;justify-content:center;gap:16px;margin-top:20px}#accept{background:#159c65;color:white}#reject{background:color-mix(in srgb,CanvasText 8%,Canvas);color:CanvasText}#open{display:block;min-height:36px;margin:6px auto 0;padding:6px 12px;font-size:12px;background:transparent;color:GrayText}
</style><p class="kind">即应 · 通话邀请</p><h1 id="name">即应来电</h1><p>邀请你加入通话</p><nav><button id="reject" aria-label="拒绝通话">拒绝</button><button id="accept" aria-label="接听通话">接听</button></nav><button id="open">查看详情</button><script>window.rtcIncoming.listen(function(call){document.getElementById('name').textContent=call.name;document.getElementById('name').title=call.name});['accept','reject','open'].forEach(function(action){document.getElementById(action).onclick=function(){document.querySelectorAll('button').forEach(function(b){b.disabled=true});window.rtcIncoming.action(action)}})</script></html>`
