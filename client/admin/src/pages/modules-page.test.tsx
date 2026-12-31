// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import ModulesPage from "./modules-page"
const request = vi.hoisted(() => vi.fn())
vi.mock("@/lib/module-settings", () => ({ requestModuleSettings: request }))
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

it("configures meetings without changing the document module", async () => {
  const initial = {
    document_service_url: "https://docs.test",
    meeting_public_url: "",
  }
  request
    .mockResolvedValueOnce(initial)
    .mockImplementation(async (value) => value)
  render(<ModulesPage />)
  const input = await screen.findByLabelText("会议服务地址")
  await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false))
  fireEvent.change(input, { target: { value: "http://10.10.4.141:8090" } })
  fireEvent.click(screen.getByRole("button", { name: "保存" }))
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith({
      ...initial,
      meeting_public_url: "http://10.10.4.141:8090",
    })
  )
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull()
  )
  fireEvent.change(input, { target: { value: "" } })
  fireEvent.click(screen.getByRole("button", { name: "保存" }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith(initial))
})
it("saves HTTP addresses and explicitly clears the module", async () => {
  const initial = {
    document_service_url: "",
    meeting_public_url: "",
  }
  request
    .mockResolvedValueOnce(initial)
    .mockImplementation(async (value) => value)
  render(<ModulesPage />)
  const service = await screen.findByLabelText("文档服务地址")
  await waitFor(() =>
    expect((service as HTMLInputElement).disabled).toBe(false)
  )
  fireEvent.change(service, { target: { value: "http://10.10.4.141:18084" } })
  fireEvent.click(screen.getByRole("button", { name: "保存" }))
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith({
      ...initial,
      document_service_url: "http://10.10.4.141:18084",
    })
  )
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "清空全部" }) as HTMLButtonElement)
        .disabled
    ).toBe(false)
  )
  fireEvent.click(screen.getByRole("button", { name: "清空全部" }))
  fireEvent.click(screen.getByRole("button", { name: "保存" }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith(initial))
})
