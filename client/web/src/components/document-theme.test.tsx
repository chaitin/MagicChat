import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it } from "vitest"
import { documentWorkspaceThemeScript } from "../../../shared/document-theme"
import { ThemeProvider, useTheme } from "./theme-provider"

function ThemeControl() {
  const { theme, setTheme } = useTheme()
  return <button onClick={() => setTheme("dark")}>{theme}</button>
}

const storageDescriptor = Object.getOwnPropertyDescriptor(
  window,
  "localStorage"
)!
beforeEach(() => {
  // Use jsdom's real Storage because StorageEvent validates storageArea.
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: (() => {
      const frame = document.createElement("iframe")
      document.body.append(frame)
      return frame.contentWindow!.localStorage
    })(),
  })
  localStorage.clear()
  document.documentElement.className = ""
  document.documentElement.style.colorScheme = ""
})
afterEach(() => {
  Object.defineProperty(window, "localStorage", storageDescriptor)
})

it("synchronizes native theme changes without remounting document content", async () => {
  let mounts = 0
  function Document() {
    mounts++
    return <iframe title="document" src="about:blank" />
  }
  render(
    <ThemeProvider defaultTheme="dark">
      <ThemeControl />
      <Document />
    </ThemeProvider>
  )
  const frame = screen.getByTitle("document")
  expect(document.documentElement).toHaveClass("dark")
  act(() => {
    window.eval(documentWorkspaceThemeScript("light"))
  })
  await waitFor(() =>
    expect(screen.getByRole("button")).toHaveTextContent("light")
  )
  expect(document.documentElement).toHaveClass("light")
  expect(document.documentElement.style.colorScheme).toBe("light")
  expect(localStorage.getItem("theme")).toBe("light")
  expect(screen.getByTitle("document")).toBe(frame)
  expect(mounts).toBe(1)
  fireEvent.click(screen.getByRole("button"))
  expect(document.documentElement.style.colorScheme).toBe("dark")
  act(() => {
    window.eval(documentWorkspaceThemeScript("system"))
  })
  await waitFor(() =>
    expect(screen.getByRole("button")).toHaveTextContent("system")
  )
  expect(document.documentElement.style.colorScheme).toBe("light")
})

it("uses the native preference before the workspace mounts", () => {
  window.eval(documentWorkspaceThemeScript("light"))
  render(
    <ThemeProvider defaultTheme="dark">
      <ThemeControl />
    </ThemeProvider>
  )
  expect(screen.getByRole("button")).toHaveTextContent("light")
  expect(document.documentElement.style.colorScheme).toBe("light")
})

it("leaves the independent editor origin and unrelated pages untouched", () => {
  window.eval(documentWorkspaceThemeScript("dark", "https://docs.example"))
  expect(localStorage.getItem("theme")).toBeNull()
  window.eval(documentWorkspaceThemeScript("dark", "http://localhost"))
  expect(localStorage.getItem("theme")).toBeNull()
  history.replaceState(null, "", "/documents")
  try {
    window.eval(documentWorkspaceThemeScript("light", "http://localhost"))
    expect(localStorage.getItem("theme")).toBe("light")
  } finally {
    history.replaceState(null, "", "/")
  }
})
