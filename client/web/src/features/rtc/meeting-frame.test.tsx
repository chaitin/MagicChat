import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { MeetingFrame } from "./meeting-frame"

beforeEach(() => {
  vi.spyOn(window, "confirm").mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it("keeps meeting loader metrics and phase stable until the embedded document loads", () => {
  let now = 123
  vi.spyOn(Date, "now").mockImplementation(() => now)
  const props = {
    url: "https://meet.example/?media_mode=video",
    onClose: vi.fn(),
  }
  const view = render(<MeetingFrame {...props} />)
  const loading = screen.getByRole("status")
  const spinner = loading.querySelector("span")!
  expect(loading.textContent).toBe("正在加载会议…")
  expect(spinner.style.width).toBe("22px")
  expect(spinner.style.animationDuration).toBe("800ms")
  expect(spinner.style.animationDelay).toBe("-123ms")
  now += 250
  view.rerender(<MeetingFrame {...props} />)
  expect(screen.getByRole("status")).toBe(loading)
  expect(spinner.style.animationDelay).toBe("-123ms")
  fireEvent.load(screen.getByTitle("MagicMeet 会议"))
  expect(screen.queryByRole("status")).toBeNull()
})

it.each([
  ["https:", "http://10.10.4.141:18085", false],
  ["http:", "http://10.10.4.141:18085", true],
  ["https:", "https://meet.example", true],
])(
  "handles a %s chat page and %s meeting service",
  (protocol, origin, embedded) => {
    vi.stubGlobal("location", { protocol, origin: `${protocol}//chat.example` })
    const close = vi.fn()
    const url = `${origin}/?conversation_id=group&media_mode=video`
    render(<MeetingFrame url={url} onClose={close} />)
    if (embedded) {
      const frame = screen.getByTitle("MagicMeet 会议")
      expect(frame.getAttribute("allow")).toContain("speaker-selection")
      expect(
        new URL(frame.getAttribute("src")!).searchParams.get("embed_origin")
      ).toBe(location.origin)
      const shell = screen.getByRole("region", { name: "会议页面" })
      expect(shell.className).toContain("560px")
      fireEvent(
        window,
        new MessageEvent("message", {
          origin,
          source: (frame as HTMLIFrameElement).contentWindow,
          data: { kind: "magicmeet:status", active: true },
        })
      )
      expect(shell.className).toContain("560px")
      fireEvent(
        window,
        new MessageEvent("message", {
          origin,
          source: (frame as HTMLIFrameElement).contentWindow,
          data: { kind: "magicmeet:status", active: true, media_mode: "video" },
        })
      )
      expect(shell.className).toContain("960px")
      fireEvent.click(screen.getByRole("button", { name: "放大窗口" }))
      expect(shell.className).toContain("inset-4")
      fireEvent.click(screen.getByRole("button", { name: "还原窗口" }))
      fireEvent(
        window,
        new MessageEvent("message", {
          origin,
          source: (frame as HTMLIFrameElement).contentWindow,
          data: { kind: "magicmeet:status", active: false },
        })
      )
      expect(shell.className).toContain("560px")
    } else {
      expect(screen.queryByTitle("MagicMeet 会议")).toBeNull()
      expect(screen.getByRole("status")).toHaveTextContent(
        "无法嵌入 HTTPS 页面"
      )
      const link = screen.getByRole("link", { name: "独立窗口打开" })
      expect(link).toHaveAttribute("href", url)
      expect(link).toHaveAttribute("target", "_blank")
      expect(link).toHaveAttribute("rel", "noopener noreferrer")
      fireEvent.click(screen.getByRole("button", { name: "关闭会议页" }))
      expect(close).toHaveBeenCalledOnce()
      expect(screen.queryByText("正在离开…")).toBeNull()
    }
  }
)

function windowFixture() {
  vi.stubGlobal("location", {
    protocol: "https:",
    origin: "https://chat.example",
  })
  vi.stubGlobal("innerWidth", 1280)
  vi.stubGlobal("innerHeight", 900)
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrame = 0
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.set(++nextFrame, fn)
    return nextFrame
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
  render(
    <MeetingFrame
      url="https://meet.example/?media_mode=video"
      onClose={vi.fn()}
    />
  )
  const shell = screen.getByRole("region", { name: "会议页面" })
  const iframe = screen.getByTitle("MagicMeet 会议") as HTMLIFrameElement
  const bounds = { left: 200, top: 150, width: 560, height: 440 }
  vi.spyOn(shell, "getBoundingClientRect").mockImplementation(
    () => bounds as DOMRect
  )
  const down = (element: HTMLElement) => {
    element.setPointerCapture = vi.fn()
    element.hasPointerCapture = () => true
    element.releasePointerCapture = vi.fn()
    pointer(element, "pointerdown", 230, 170)
  }
  return {
    shell,
    iframe,
    bounds,
    down,
    frames,
    handle: screen.getByTitle("拖动会议窗口"),
    resize: screen.getByRole("button", { name: "调整会议窗口大小" }),
    status(active: boolean) {
      fireEvent(
        window,
        new MessageEvent("message", {
          origin: "https://meet.example",
          source: iframe.contentWindow,
          data: { kind: "magicmeet:status", active, media_mode: "video" },
        })
      )
    },
    draw() {
      for (const [id, fn] of frames) {
        frames.delete(id)
        fn(0)
      }
    },
  }
}

function pointer(element: HTMLElement, type: string, x: number, y: number) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: x,
    clientY: y,
  })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    isPrimary: { value: true },
  })
  fireEvent(element, event)
}

it("anchors a centered window before room status changes and restores iframe input after a drag", () => {
  const f = windowFixture()
  f.down(f.handle)
  expect(f.iframe.classList.contains("border-0")).toBe(true)
  expect(f.iframe.classList.contains("pointer-events-none")).toBe(true)
  expect(f.shell.style.left).toBe("200px")
  expect(f.shell.style.top).toBe("150px")
  expect(f.shell.style.translate).toBe("none")
  f.bounds.width = 960
  f.bounds.height = 640
  f.status(true)
  expect(f.shell.style.left).toBe("200px")
  pointer(f.handle, "pointermove", 270, 200)
  f.draw()
  expect(f.shell.style.transform).toBe("translate3d(40px, 30px, 0)")
  pointer(f.handle, "pointerup", 270, 200)
  expect(f.shell.style.left).toBe("240px")
  expect(f.shell.style.top).toBe("180px")
  expect(f.shell.style.transform).toBe("")
  expect(f.iframe.classList.contains("pointer-events-none")).toBe(false)
})

it.each([
  ["放大窗口", "还原窗口"],
  ["最小化", "返回会议"],
])(
  "clears a captured gesture when %s removes its handle",
  (toggle, restore) => {
    const f = windowFixture()
    f.down(f.handle)
    pointer(f.handle, "pointermove", 270, 200)
    expect(f.frames.size).toBe(1)
    fireEvent.click(screen.getByRole("button", { name: toggle }))
    expect(f.frames.size).toBe(0)
    expect(f.iframe.classList.contains("pointer-events-none")).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: restore }))
    expect(
      screen.getByTitle("拖动会议窗口").classList.contains("cursor-grabbing")
    ).toBe(false)
    expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
  }
)

it("resizes without replacing the iframe and preserves the chosen size through meeting and window modes", () => {
  const f = windowFixture()
  f.down(f.resize)
  pointer(f.resize, "pointermove", 330, 250)
  f.draw()
  expect(f.shell.style.width).toBe("660px")
  expect(f.shell.style.height).toBe("520px")
  pointer(f.resize, "pointerup", 330, 250)
  f.status(true)
  expect(f.shell.style.width).toBe("660px")
  expect(f.shell.style.height).toBe("520px")
  fireEvent.click(screen.getByRole("button", { name: "放大窗口" }))
  expect(f.shell.style.width).toBe("")
  fireEvent.click(screen.getByRole("button", { name: "还原窗口" }))
  expect(f.shell.style.width).toBe("660px")
  fireEvent.click(screen.getByRole("button", { name: "最小化" }))
  fireEvent.click(screen.getByRole("button", { name: "返回会议" }))
  expect(f.shell.style.height).toBe("520px")
  expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
})

it("bounds resizing and supports keyboard adjustment", () => {
  const f = windowFixture()
  f.down(f.resize)
  pointer(f.resize, "pointermove", -1000, -1000)
  pointer(f.resize, "pointerup", -1000, -1000)
  expect(f.shell.style.width).toBe("320px")
  expect(f.shell.style.height).toBe("240px")
  f.bounds.width = 320
  f.bounds.height = 240
  fireEvent.keyDown(f.resize, { key: "ArrowRight" })
  expect(f.shell.style.width).toBe("330px")
  f.down(f.resize)
  pointer(f.resize, "pointermove", 10000, 10000)
  pointer(f.resize, "pointercancel", 10000, 10000)
  expect(f.shell.style.width).toBe("1064px")
  expect(f.shell.style.height).toBe("734px")
  expect(f.iframe.classList.contains("pointer-events-none")).toBe(false)
})

it("commits the last resize even if the last pointer move has not painted", () => {
  const f = windowFixture()
  f.down(f.resize)
  pointer(f.resize, "pointermove", 330, 250)
  f.draw()
  pointer(f.resize, "pointermove", 230, 170)
  pointer(f.resize, "pointerup", 230, 170)
  expect(f.shell.style.width).toBe("560px")
  expect(f.shell.style.height).toBe("440px")
  expect(f.frames.size).toBe(0)
})

it("opens the current meeting in a new tab and keeps the embedded call intact", () => {
  const f = windowFixture()
  const id = "11111111-1111-4111-8111-111111111111"
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: f.iframe.contentWindow,
      data: {
        kind: "magicmeet:status",
        active: true,
        media_mode: "video",
        meeting_id: id,
      },
    })
  )
  const link = screen.getByRole("link", { name: "在新标签页打开会议" })
  expect(link).toHaveAttribute("href", "https://meet.example/meetings/" + id)
  expect(link).toHaveAttribute("target", "_blank")
  expect(link).toHaveAttribute("rel", "noopener noreferrer")
  expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
})
it("docks away from the composer and keeps the expanded position when the dock is dragged", () => {
  const f = windowFixture()
  f.down(f.handle)
  pointer(f.handle, "pointermove", 270, 200)
  pointer(f.handle, "pointerup", 270, 200)
  const expanded = { left: f.shell.style.left, top: f.shell.style.top }
  fireEvent.click(screen.getByRole("button", { name: "最小化" }))
  expect(f.shell.className).not.toContain("bottom-4")
  expect(f.shell.style.left).toBe("200px")
  const handle = screen.getByTitle("拖动会议窗口")
  f.down(handle)
  pointer(handle, "pointermove", 250, 185)
  pointer(handle, "pointerup", 250, 185)
  fireEvent.click(screen.getByRole("button", { name: "返回会议" }))
  expect(f.shell.style.left).toBe(expanded.left)
  expect(f.shell.style.top).toBe(expanded.top)
  expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
})

it("waits for the embedded media to stop before navigating the new tab", () => {
  windowFixture()
  const close = vi.fn()
  cleanup()
  render(<MeetingFrame url="https://meet.example/" onClose={close} />)
  const iframe = screen.getByTitle("MagicMeet 会议") as HTMLIFrameElement
  const id = "11111111-1111-4111-8111-111111111111"
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: iframe.contentWindow,
      data: {
        kind: "magicmeet:status",
        active: true,
        media_mode: "video",
        meeting_id: id,
      },
    })
  )
  const replace = vi.fn()
  const tab = {
    opener: window,
    closed: false,
    location: { replace },
    close: vi.fn(),
  }
  const open = vi
    .spyOn(window, "open")
    .mockReturnValue(tab as unknown as Window)
  const send = vi.spyOn(iframe.contentWindow!, "postMessage")
  fireEvent.click(screen.getByRole("link", { name: "在新标签页打开会议" }))
  expect(open).toHaveBeenCalledWith("about:blank", "_blank")
  expect(tab.opener).toBeNull()
  expect(replace).not.toHaveBeenCalled()
  const command = send.mock.calls.at(-1)![0] as { id: string }
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://evil.test",
      source: iframe.contentWindow,
      data: { kind: "magicmeet:handoff-ready", id: command.id },
    })
  )
  expect(replace).not.toHaveBeenCalled()
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: iframe.contentWindow,
      data: { kind: "magicmeet:handoff-ready", id: command.id },
    })
  )
  expect(replace).toHaveBeenCalledWith(
    "https://meet.example/meetings/" + id + "#handoff=1"
  )
  expect(close).toHaveBeenCalledOnce()
  expect(tab.close).not.toHaveBeenCalled()
  open.mockRestore()
})

it("keeps the original call when the browser blocks the handoff tab", () => {
  const f = windowFixture()
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: f.iframe.contentWindow,
      data: {
        kind: "magicmeet:status",
        active: true,
        media_mode: "video",
        meeting_id: "11111111-1111-4111-8111-111111111111",
      },
    })
  )
  const open = vi.spyOn(window, "open").mockReturnValue(null)
  const send = vi.spyOn(f.iframe.contentWindow!, "postMessage")
  fireEvent.click(screen.getByRole("link", { name: "在新标签页打开会议" }))
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
  expect(screen.getByRole("alert").textContent).toContain("浏览器拦截")
  open.mockRestore()
})

it("hides immediately on a trusted leave start while keeping the iframe alive for cleanup", () => {
  const close = vi.fn()
  const activity = vi.fn()
  render(
    <MeetingFrame
      url="https://meet.example/"
      onClose={close}
      onActivity={activity}
    />
  )
  const frame = screen.getByTitle("MagicMeet 会议") as HTMLIFrameElement
  const shell = screen.getByRole("region", { name: "会议页面" })
  const message = (origin: string, kind: string, extra = {}) =>
    fireEvent(
      window,
      new MessageEvent("message", {
        origin,
        source: frame.contentWindow,
        data: { kind, ...extra },
      })
    )
  message("https://meet.example", "magicmeet:status", {
    active: true,
    media_mode: "video",
  })
  const layout = shell.className
  message("https://untrusted.example", "magicmeet:closing")
  expect(shell).toBeVisible()
  message("https://meet.example", "magicmeet:closing")
  expect(shell).not.toBeVisible()
  expect(frame.isConnected).toBe(true)
  expect(close).not.toHaveBeenCalled()
  message("https://meet.example", "magicmeet:status", { active: false })
  expect(shell.className).toBe(layout)
  expect(activity).toHaveBeenCalledExactlyOnceWith(true)
  message("https://meet.example", "magicmeet:close-failed")
  expect(shell).toBeVisible()
  expect(screen.getByRole("alert")).toBeInTheDocument()
  message("https://meet.example", "magicmeet:closing")
  expect(shell).not.toBeVisible()
  expect(shell.querySelector('[role="alert"]')).toBeNull()
})

it("hides the frame as soon as the host close button is clicked", () => {
  render(<MeetingFrame url="https://meet.example/" onClose={() => {}} />)
  const shell = screen.getByRole("region", { name: "会议页面" })
  const frame = screen.getByTitle("MagicMeet 会议")
  fireEvent.click(screen.getByRole("button", { name: "关闭会议页" }))
  expect(shell).not.toBeVisible()
  expect(frame.isConnected).toBe(true)
})

it("does not expose a takeover marker through middle-click, context menu or a handoff timeout", () => {
  vi.useFakeTimers()
  const f = windowFixture()
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: f.iframe.contentWindow,
      data: {
        kind: "magicmeet:status",
        active: true,
        media_mode: "video",
        meeting_id: "11111111-1111-4111-8111-111111111111",
      },
    })
  )
  const link = screen.getByRole("link", { name: "在新标签页打开会议" })
  expect(new URL(link.getAttribute("href")!).hash).toBe("")
  fireEvent.contextMenu(link)
  fireEvent(link, new MouseEvent("auxclick", { button: 1, bubbles: true }))
  expect(new URL(link.getAttribute("href")!).hash).toBe("")
  const tab = {
    opener: null,
    closed: false,
    close: vi.fn(),
    location: { replace: vi.fn() },
  }
  const open = vi
    .spyOn(window, "open")
    .mockReturnValue(tab as unknown as Window)
  const send = vi.spyOn(f.iframe.contentWindow!, "postMessage")
  fireEvent.click(link)
  act(() => vi.advanceTimersByTime(15000))
  expect(tab.location.replace).not.toHaveBeenCalled()
  expect(new URL(link.getAttribute("href")!).hash).toBe("")
  fireEvent.click(link)
  expect(
    send.mock.calls.filter(([data]) => data.kind === "magicmeet:handoff")
  ).toHaveLength(1)
  expect(open).toHaveBeenCalledOnce()
  expect(tab.close).not.toHaveBeenCalled()
  expect(link).toHaveAttribute("aria-busy", "true")
  const command = send.mock.calls.at(-1)![0] as { id: string }
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://evil.test",
      source: f.iframe.contentWindow,
      data: { kind: "magicmeet:handoff-ready", id: command.id },
    })
  )
  expect(tab.location.replace).not.toHaveBeenCalled()
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: f.iframe.contentWindow,
      data: { kind: "magicmeet:handoff-ready", id: command.id + "-stale" },
    })
  )
  expect(tab.location.replace).not.toHaveBeenCalled()
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: f.iframe.contentWindow,
      data: { kind: "magicmeet:handoff-ready", id: command.id },
    })
  )
  expect(tab.location.replace).toHaveBeenCalledWith(
    "https://meet.example/meetings/11111111-1111-4111-8111-111111111111#handoff=1"
  )
  expect(tab.close).not.toHaveBeenCalled()
})

it("generates handoff correlation IDs on an HTTP origin without randomUUID", () => {
  const f = windowFixture()
  vi.stubGlobal("location", {
    protocol: "http:",
    origin: "http://10.10.4.141:20070",
  })
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array) => bytes.fill(1),
  })
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: f.iframe.contentWindow,
      data: {
        kind: "magicmeet:status",
        active: true,
        media_mode: "video",
        meeting_id: "11111111-1111-4111-8111-111111111111",
      },
    })
  )
  const tab = {
    opener: null,
    closed: false,
    close: vi.fn(),
    location: { replace: vi.fn() },
  }
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window)
  const send = vi.spyOn(f.iframe.contentWindow!, "postMessage")
  fireEvent.click(screen.getByRole("link", { name: "在新标签页打开会议" }))
  expect(send.mock.calls.at(-1)![0].id).toMatch(/^[a-f0-9-]{36}$/)
})

it("keeps cleanup ownership after a visibility timeout or failure", () => {
  vi.useFakeTimers()
  const closing = vi.fn()
  render(
    <MeetingFrame
      url="https://meet.example/"
      onClose={() => {}}
      onClosing={closing}
    />
  )
  const iframe = screen.getByTitle("MagicMeet 会议") as HTMLIFrameElement
  fireEvent.click(screen.getByRole("button", { name: "关闭会议页" }))
  act(() => vi.advanceTimersByTime(10000))
  expect(screen.getByRole("region", { name: "会议页面" })).toBeVisible()
  expect(closing).toHaveBeenCalledExactlyOnceWith(true)
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "https://meet.example",
      source: iframe.contentWindow,
      data: { kind: "magicmeet:close-failed" },
    })
  )
  expect(closing).toHaveBeenCalledExactlyOnceWith(true)
})

it("can drag a dock minimized from expanded mode and restore expansion", () => {
  const f = windowFixture()
  fireEvent.click(screen.getByRole("button", { name: "放大窗口" }))
  fireEvent.click(screen.getByRole("button", { name: "最小化" }))
  const handle = screen.getByTitle("拖动会议窗口")
  f.down(handle)
  pointer(handle, "pointermove", 260, 220)
  pointer(handle, "pointerup", 260, 220)
  expect(f.shell.style.left).not.toBe("")
  fireEvent.click(screen.getByRole("button", { name: "返回会议" }))
  expect(f.shell.className).toContain("inset-4")
})

it.each(["failed", "closed"] as const)(
  "handles a late handoff confirmation when the destination is %s",
  (outcome) => {
    vi.useFakeTimers()
    const f = windowFixture()
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "https://meet.example",
        source: f.iframe.contentWindow,
        data: {
          kind: "magicmeet:status",
          active: true,
          media_mode: "video",
          meeting_id: "11111111-1111-4111-8111-111111111111",
        },
      })
    )
    const tab = {
      opener: null,
      closed: false,
      close: vi.fn(),
      location: { replace: vi.fn() },
    }
    const open = vi
      .spyOn(window, "open")
      .mockReturnValue(tab as unknown as Window)
    const send = vi.spyOn(f.iframe.contentWindow!, "postMessage")
    const link = screen.getByRole("link", { name: "在新标签页打开会议" })
    fireEvent.click(link)
    const id = send.mock.calls.at(-1)![0].id
    act(() => vi.advanceTimersByTime(15000))
    if (outcome === "closed") tab.closed = true
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "https://meet.example",
        source: f.iframe.contentWindow,
        data: {
          kind:
            outcome === "closed"
              ? "magicmeet:handoff-ready"
              : "magicmeet:handoff-failed",
          id,
        },
      })
    )
    expect(tab.location.replace).not.toHaveBeenCalled()
    expect(link).not.toHaveAttribute("aria-busy")
    if (outcome === "closed") {
      expect(new URL(link.getAttribute("href")!).hash).toBe("#handoff=1")
      expect(screen.getByRole("alert").textContent).toContain(
        "目标标签页已关闭"
      )
    } else {
      expect(new URL(link.getAttribute("href")!).hash).toBe("")
      expect(tab.close).toHaveBeenCalledOnce()
      fireEvent.click(link)
      expect(open).toHaveBeenCalledTimes(2)
      expect(
        send.mock.calls.filter(([data]) => data.kind === "magicmeet:handoff")
      ).toHaveLength(2)
    }
  }
)

it("plays the main video in a draggable small window without replacing the meeting iframe", () => {
  const f = windowFixture()
  f.status(true)
  const send = vi.spyOn(f.iframe.contentWindow!, "postMessage")
  const src = f.iframe.src
  fireEvent.click(screen.getByRole("button", { name: "放大窗口" }))
  fireEvent.click(screen.getByRole("button", { name: "小窗播放" }))
  expect(f.shell.className).toContain("360px")
  expect(f.iframe.style.visibility).not.toBe("hidden")
  expect(f.iframe.style.width).not.toBe("0px")
  expect(send).toHaveBeenLastCalledWith(
    { kind: "magicmeet:presentation", mode: "mini" },
    "https://meet.example"
  )
  f.down(screen.getByTitle("拖动会议窗口"))
  pointer(screen.getByTitle("拖动会议窗口"), "pointermove", 370, 270)
  f.draw()
  pointer(screen.getByTitle("拖动会议窗口"), "pointerup", 370, 270)
  expect(f.shell.style.left).toBe("340px")
  expect(f.shell.style.top).toBe("250px")
  expect(screen.queryByRole("button", { name: "返回完整会议" })).toBeNull()
  f.down(screen.getByRole("button", { name: "显示视频小窗控制" }))
  pointer(
    screen.getByRole("button", { name: "显示视频小窗控制" }),
    "pointerup",
    230,
    170
  )
  fireEvent.click(screen.getByRole("button", { name: "返回完整会议" }))
  expect(f.shell.className).toContain("inset-4")
  expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
  expect(f.iframe.src).toBe(src)
  expect(send).toHaveBeenLastCalledWith(
    { kind: "magicmeet:presentation", mode: "full" },
    "https://meet.example"
  )
})

it("accepts presentation requests only from the active meeting frame and resends after readiness", () => {
  const f = windowFixture()
  f.status(true)
  const send = vi.spyOn(f.iframe.contentWindow!, "postMessage")
  const request = (
    origin: string,
    source: Window | null,
    kind: string,
    mode = "mini"
  ) =>
    fireEvent(
      window,
      new MessageEvent("message", { origin, source, data: { kind, mode } })
    )
  request(
    "https://evil.example",
    f.iframe.contentWindow,
    "magicmeet:presentation-request"
  )
  request("https://meet.example", window, "magicmeet:presentation-request")
  expect(screen.queryByRole("button", { name: "返回完整会议" })).toBeNull()
  request(
    "https://meet.example",
    f.iframe.contentWindow,
    "magicmeet:presentation-request"
  )
  expect(screen.getByRole("button", { name: "显示视频小窗控制" })).toBeTruthy()
  request(
    "https://meet.example",
    f.iframe.contentWindow,
    "magicmeet:presentation-ready"
  )
  expect(send).toHaveBeenLastCalledWith(
    { kind: "magicmeet:presentation", mode: "mini" },
    "https://meet.example"
  )
  request(
    "https://meet.example",
    f.iframe.contentWindow,
    "magicmeet:presentation-request",
    "full"
  )
  expect(screen.queryByRole("button", { name: "返回完整会议" })).toBeNull()
})

it("restores the full presentation when the meeting ends in a small window", () => {
  const f = windowFixture()
  f.status(true)
  fireEvent.click(screen.getByRole("button", { name: "小窗播放" }))
  f.status(false)
  expect(screen.queryByRole("button", { name: "返回完整会议" })).toBeNull()
  expect(f.shell.className).toContain("560px")
  expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
})

it("reveals small playback controls on demand and hides them after inactivity", () => {
  vi.useFakeTimers()
  const f = windowFixture()
  f.status(true)
  fireEvent.click(screen.getByRole("button", { name: "小窗播放" }))
  expect(screen.queryByRole("button", { name: "返回完整会议" })).toBeNull()
  expect(f.shell.className).toContain("aspect-video")
  expect(f.iframe.style.height).toBe("100%")
  fireEvent.keyDown(screen.getByRole("button", { name: "显示视频小窗控制" }), {
    key: "Enter",
  })
  expect(screen.getByRole("button", { name: "返回完整会议" })).toBeTruthy()
  act(() => vi.advanceTimersByTime(3000))
  expect(screen.queryByRole("button", { name: "返回完整会议" })).toBeNull()
})

it.each(["小窗播放", "最小化"])(
  "%s follows the visual viewport and restores the preferred position after the keyboard closes",
  (label) => {
    const f = windowFixture()
    const viewport = Object.assign(new EventTarget(), {
      width: 1280,
      height: 900,
      offsetLeft: 0,
      offsetTop: 0,
    })
    vi.stubGlobal("visualViewport", viewport)
    f.status(true)
    Object.assign(f.bounds, { left: 160, top: 560, width: 320, height: 180 })
    vi.mocked(f.shell.getBoundingClientRect).mockImplementation(
      () =>
        ({
          ...f.bounds,
          left: parseFloat(f.shell.style.left) || f.bounds.left,
          top: parseFloat(f.shell.style.top) || f.bounds.top,
        }) as DOMRect
    )
    fireEvent.click(screen.getByRole("button", { name: label }))
    expect(f.shell.style.top).toBe("560px")
    const frame = f.iframe
    for (let i = 0; i < 2; i++) {
      viewport.height = 400
      act(() => viewport.dispatchEvent(new Event("resize")))
      expect(f.shell.style.top).toBe("220px")
      viewport.offsetTop = 80
      viewport.offsetLeft = 200
      act(() => viewport.dispatchEvent(new Event("scroll")))
      expect(f.shell.style.top).toBe("300px")
      expect(f.shell.style.left).toBe("200px")
      if (label === "小窗播放") {
        const handle = screen.getByRole("button", { name: "显示视频小窗控制" })
        f.down(handle)
        pointer(handle, "pointerup", 230, 170)
      }
      viewport.height = 900
      viewport.offsetTop = viewport.offsetLeft = 0
      act(() => viewport.dispatchEvent(new Event("resize")))
      expect(f.shell.style.top).toBe("560px")
      expect(f.shell.style.left).toBe("160px")
      expect(screen.getByTitle("MagicMeet 会议")).toBe(frame)
    }
    viewport.height = 400
    act(() => viewport.dispatchEvent(new Event("resize")))
    const handle = screen.getByTitle("拖动会议窗口")
    f.down(handle)
    pointer(handle, "pointermove", 250, 120)
    pointer(handle, "pointerup", 250, 120)
    viewport.height = 900
    act(() => viewport.dispatchEvent(new Event("resize")))
    expect(f.shell.style.top).toBe("170px")
    expect(f.shell.style.left).toBe("180px")
  }
)

it("keeps the meeting running when window-close confirmation is cancelled", () => {
  const f = windowFixture()
  const post = vi.spyOn(f.iframe.contentWindow!, "postMessage")
  post.mockClear()
  vi.mocked(window.confirm).mockReturnValue(false)
  fireEvent.click(screen.getByRole("button", { name: "关闭会议页" }))
  expect(post).not.toHaveBeenCalled()
  expect(screen.queryByText("正在离开…")).toBeNull()
  expect(screen.getByTitle("MagicMeet 会议")).toBe(f.iframe)
})

it("presents a received private call as a call on the session route", () => {
  render(
    <MeetingFrame
      url="https://meet.example/meetings/12345678-1234-4123-8123-123456789abc"
      kind="call"
      onClose={vi.fn()}
    />
  )
  expect(screen.getByRole("region", { name: "通话页面" })).toBeTruthy()
  expect(screen.getByTitle("MagicMeet 通话")).toBeTruthy()
  expect(screen.getByRole("link", { name: "在新标签页打开通话" })).toBeTruthy()
  expect(screen.queryByRole("region", { name: "会议页面" })).toBeNull()
})
