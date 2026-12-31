import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MeetingPresenceSource } from "./meeting-presence-source"
import { RTCProvider, RTCActiveMeetingBanner } from "./rtc-provider"
import { ClientDataContext, type ClientDataContextValue } from "@/lib/client-data-context"
import { testSDK } from "./test-sdk"

afterEach(cleanup)
const id = "11111111-1111-4111-8111-111111111111"
it("only accepts presence from the service frame for the immutable account", () => {
  const changed = vi.fn()
  render(<MeetingPresenceSource origin="https://meet.test" account="alice" onChange={changed} />)
  const frame = screen.getByTitle("同步进行中的会议") as HTMLIFrameElement
  const data = { kind: "magicmeet:presence", account: "alice", meeting: { id, media_mode: "audio" } }
  const send = (origin: string, source: Window | null, message: unknown = data) => fireEvent(window, new MessageEvent("message", { origin, source, data: message }))
  send("https://evil.test", frame.contentWindow)
  send("https://meet.test", window)
  send("https://meet.test", frame.contentWindow, { ...data, account: "bob" })
  send("https://meet.test", frame.contentWindow, { ...data, meeting: { id: "bad", media_mode: "audio" } })
  expect(changed).not.toHaveBeenCalled()
  send("https://meet.test", frame.contentWindow)
  expect(changed).toHaveBeenLastCalledWith(data.meeting)
  send("https://meet.test", frame.contentWindow, { ...data, meeting: null })
  expect(changed).toHaveBeenLastCalledWith(null)
})

it("shows the ongoing banner, opens the meeting without claiming it and removes it when ended", async () => {
  const sdk = testSDK(async <T,>() => ({ enabled: true, url: "https://meet.test" }) as T)
  const open = vi.spyOn(sdk.meetings, "open")
  render(<ClientDataContext.Provider value={{ me: { id: "alice" } } as ClientDataContextValue}>
    <RTCProvider sdk={sdk}><RTCActiveMeetingBanner /></RTCProvider>
  </ClientDataContext.Provider>)
  const frame = await screen.findByTitle("同步进行中的会议") as HTMLIFrameElement
  const send = (meeting: unknown) => fireEvent(window, new MessageEvent("message", {
    origin: "https://meet.test", source: frame.contentWindow,
    data: { kind: "magicmeet:presence", account: "alice", meeting },
  }))
  send({ id, media_mode: "video" })
  const banner = screen.getByRole("button", { name: "会议进行中，查看或接管" })
  expect(banner).toBeVisible()
  expect(open).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(banner) })
  expect(open).toHaveBeenCalledWith({ path: "/meetings/" + id, params: undefined })
  send(null)
  expect(screen.queryByRole("button", { name: "会议进行中，查看或接管" })).toBeNull()
})

function configurableProvider() {
  let launch = { enabled: true, url: "https://meet.test" }
  const sdk = testSDK(async <T,>() => ({ ...launch }) as T)
  const open = vi.spyOn(sdk.meetings, "open")
  render(<ClientDataContext.Provider value={{ me: { id: "alice" } } as ClientDataContextValue}>
    <RTCProvider sdk={sdk}><RTCActiveMeetingBanner /></RTCProvider>
  </ClientDataContext.Provider>)
  return {
    open,
    async configure(change: Partial<typeof launch>) {
      launch = { ...launch, ...change }
      await act(async () => { await sdk.modules.setForeground(true) })
    },
    send(frame: HTMLIFrameElement, meetingId: string | null = id, origin = "https://meet.test", source = frame.contentWindow) {
      fireEvent(window, new MessageEvent("message", { origin, source,
        data: { kind: "magicmeet:presence", account: "alice", meeting: meetingId ? { id: meetingId, media_mode: "video" } : null },
      }))
    },
  }
}

it("hides cached presence when meetings are disabled and waits for a fresh report when re-enabled", async () => {
  const h = configurableProvider()
  const oldFrame = await screen.findByTitle("同步进行中的会议") as HTMLIFrameElement
  const oldSource = oldFrame.contentWindow
  h.send(oldFrame)
  expect(screen.getByRole("button", { name: "会议进行中，查看或接管" })).toBeVisible()
  await h.configure({ enabled: false })
  expect(screen.queryByTitle("同步进行中的会议")).toBeNull()
  expect(screen.queryByRole("button", { name: "会议进行中，查看或接管" })).toBeNull()
  await h.configure({ enabled: true })
  const frame = screen.getByTitle("同步进行中的会议") as HTMLIFrameElement
  expect(screen.queryByRole("button", { name: "会议进行中，查看或接管" })).toBeNull()
  h.send(oldFrame, id, "https://meet.test", oldSource)
  expect(screen.queryByRole("button", { name: "会议进行中，查看或接管" })).toBeNull()
  h.send(frame)
  expect(screen.getByRole("button", { name: "会议进行中，查看或接管" })).toBeVisible()
  expect(h.open).not.toHaveBeenCalled()
})

it("drops the previous service's meeting and opens only a freshly reported meeting on its replacement", async () => {
  const h = configurableProvider()
  const oldFrame = await screen.findByTitle("同步进行中的会议") as HTMLIFrameElement
  const oldSource = oldFrame.contentWindow
  h.send(oldFrame)
  await h.configure({})
  expect(screen.getByRole("button", { name: "会议进行中，查看或接管" })).toBeVisible()
  expect(screen.getByTitle("同步进行中的会议")).toBe(oldFrame)
  await h.configure({ url: "https://new-meet.test" })
  const frame = screen.getByTitle("同步进行中的会议") as HTMLIFrameElement
  expect(frame.src).toContain("https://new-meet.test/embed/presence")
  expect(screen.queryByRole("button", { name: "会议进行中，查看或接管" })).toBeNull()
  h.send(oldFrame, id, "https://meet.test", oldSource)
  expect(screen.queryByRole("button", { name: "会议进行中，查看或接管" })).toBeNull()
  const nextId = "22222222-2222-4222-8222-222222222222"
  h.send(frame, nextId, "https://new-meet.test")
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "会议进行中，查看或接管" })) })
  expect(h.open).toHaveBeenCalledExactlyOnceWith({ path: "/meetings/" + nextId, params: undefined })
  await h.configure({ url: "https://meet.test" })
  expect(screen.queryByRole("button", { name: "会议进行中，查看或接管" })).toBeNull()
})


it("opens a trusted private incoming call once while keeping acceptance in the call page", async () => {
 const sdk = testSDK(async <T,>() => ({enabled:true,url:"https://meet.test"}) as T)
 const open = vi.spyOn(sdk.meetings,"open")
 render(<ClientDataContext.Provider value={{me:{id:"alice"}} as ClientDataContextValue}><RTCProvider sdk={sdk}><p>Chat</p></RTCProvider></ClientDataContext.Provider>)
 const frame = await screen.findByTitle("同步进行中的会议") as HTMLIFrameElement
 const message = {kind:"magicmeet:incoming-call",account:"alice",call:{id}}
 const receive = async (account="alice") => act(async()=>{fireEvent(window,new MessageEvent("message",{origin:"https://meet.test",source:frame.contentWindow,data:{...message,account}}))})
 await receive("another-account")
 expect(open).not.toHaveBeenCalled()
 await receive()
 await receive()
 expect(open).toHaveBeenCalledTimes(1)
 expect(open).toHaveBeenCalledWith({path:"/meetings/"+id,params:undefined})
})
