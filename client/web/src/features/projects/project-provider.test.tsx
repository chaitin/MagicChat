import { act, render, screen, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useProjects } from "./project-context"
import { ProjectProvider } from "./project-provider"

const list = vi.hoisted(() => vi.fn())
vi.mock("@/lib/project-data-api", () => ({ listClientProjects: list }))

it("项目刷新只通知订阅者，切换账号后忽略旧请求的认证错误", async () => {
  let reject!: (error: Error) => void
  const pending = new Promise((_, fail) => {
    reject = fail
  })
  list
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({
      projects: [{ id: "新账号" }],
      personalProject: null,
      nextCursor: null,
    })
  const handleError = vi.fn()
  const renderOther = vi.fn()
  function Other() {
    renderOther()
    return null
  }
  function List() {
    const { projects } = useProjects()
    return <span>{projects[0]?.id}</span>
  }
  function tree(id: string) {
    return (
      <ProjectProvider key={id} active handleError={handleError}>
        <Other />
        <List />
      </ProjectProvider>
    )
  }
  const view = render(tree("a"))
  await waitFor(() => expect(list).toHaveBeenCalledOnce())
  view.rerender(tree("b"))
  const renders = renderOther.mock.calls.length
  await screen.findByText("新账号")
  await act(async () => {
    reject(new Error("unauthorized"))
    await pending.catch(() => undefined)
  })
  expect(handleError).not.toHaveBeenCalled()
  expect(renderOther).toHaveBeenCalledTimes(renders)
  expect(screen.getByText("新账号")).toBeVisible()
})
