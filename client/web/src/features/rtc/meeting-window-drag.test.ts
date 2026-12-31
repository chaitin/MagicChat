import { afterEach, expect, it, vi } from "vitest"
import { bindMeetingWindowDrag } from "../../../../shared/meeting-window-drag"
afterEach(() => vi.unstubAllGlobals())
it("clamps touch dragging, releases canceled gestures, and keeps the small window reachable on resize", () => {
  const panel = document.createElement("section"),
    handle = document.createElement("div")
  Object.defineProperties(window, {
    innerWidth: { configurable: true, value: 900 },
    innerHeight: { configurable: true, value: 700 },
  })
  let width = 320,
    height = 220
  panel.getBoundingClientRect = () =>
    ({
      left: parseFloat(panel.style.left) || 8,
      top: parseFloat(panel.style.top) || 80,
      width,
      height,
    }) as DOMRect
  handle.setPointerCapture = vi.fn()
  handle.hasPointerCapture = () => true
  handle.releasePointerCapture = vi.fn()
  const dispose = bindMeetingWindowDrag(panel, handle)
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, {
      clientX: x,
      clientY: y,
      button: 0,
      cancelable: true,
    })
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      isPrimary: { value: true },
    })
    handle.dispatchEvent(event)
  }
  pointer("pointerdown", 20, 90)
  pointer("pointermove", 2000, 2000)
  expect(panel.style.left).toBe("580px")
  expect(panel.style.top).toBe("480px")
  pointer("pointercancel", 2000, 2000)
  pointer("pointermove", 0, 0)
  expect(panel.style.left).toBe("580px")
  expect(handle.releasePointerCapture).toHaveBeenCalledWith(1)
  width = 800
  height = 650
  window.dispatchEvent(new Event("resize"))
  expect(panel.style.left).toBe("100px")
  expect(panel.style.top).toBe("50px")
  dispose()
  handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }))
  expect(panel.style.left).toBe("100px")
})

it("treats a short tap as an action and never activates after a drag or cancellation", () => {
  const panel = document.createElement("section"),
    handle = document.createElement("div")
  panel.getBoundingClientRect = () =>
    ({ left: 8, top: 80, width: 320, height: 180 }) as DOMRect
  handle.setPointerCapture = vi.fn()
  handle.hasPointerCapture = () => true
  handle.releasePointerCapture = vi.fn()
  const tap = vi.fn(),
    drag = vi.fn()
  const dispose = bindMeetingWindowDrag(panel, handle, tap, drag)
  const pointer = (type: string, x: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: 100, button: 0 })
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      isPrimary: { value: true },
    })
    handle.dispatchEvent(event)
  }
  pointer("pointerdown", 10)
  pointer("pointermove", 13)
  pointer("pointerup", 13)
  expect(tap).toHaveBeenCalledOnce()
  expect(drag).not.toHaveBeenCalled()
  pointer("pointerdown", 10)
  pointer("pointermove", 100)
  pointer("pointerup", 100)
  expect(tap).toHaveBeenCalledOnce()
  expect(drag).toHaveBeenCalledOnce()
  pointer("pointerdown", 10)
  pointer("pointercancel", 10)
  expect(tap).toHaveBeenCalledOnce()
  dispose()
})

it("temporarily avoids the keyboard and viewport panning, then restores the user's position", () => {
  const viewport = Object.assign(new EventTarget(), {
    width: 400,
    height: 800,
    offsetLeft: 0,
    offsetTop: 0,
  })
  vi.stubGlobal("visualViewport", viewport)
  const panel = document.createElement("section")
  const handle = document.createElement("div")
  panel.style.left = "60px"
  panel.style.top = "560px"
  panel.getBoundingClientRect = () =>
    ({
      left: parseFloat(panel.style.left),
      top: parseFloat(panel.style.top),
      width: 320,
      height: 180,
    }) as DOMRect
  handle.setPointerCapture = vi.fn()
  handle.hasPointerCapture = () => true
  handle.releasePointerCapture = vi.fn()
  const tap = vi.fn()
  const dispose = bindMeetingWindowDrag(panel, handle, tap)
  for (let i = 0; i < 2; i++) {
    viewport.height = 400
    viewport.dispatchEvent(new Event("resize"))
    expect(panel.style.top).toBe("220px")
    viewport.offsetTop = 80
    viewport.offsetLeft = 90
    viewport.dispatchEvent(new Event("scroll"))
    expect(panel.style.top).toBe("300px")
    expect(panel.style.left).toBe("90px")
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))
    viewport.height = 800
    viewport.offsetTop = viewport.offsetLeft = 0
    viewport.dispatchEvent(new Event("resize"))
    expect(panel.style.top).toBe("560px")
    expect(panel.style.left).toBe("60px")
  }
  expect(tap).toHaveBeenCalledTimes(2)
  viewport.height = 400
  viewport.dispatchEvent(new Event("resize"))
  handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }))
  expect(panel.style.top).toBe("204px")
  viewport.height = 800
  viewport.dispatchEvent(new Event("resize"))
  expect(panel.style.top).toBe("204px")
  dispose()
  viewport.offsetTop = 600
  viewport.dispatchEvent(new Event("scroll"))
  expect(panel.style.top).toBe("204px")
})
