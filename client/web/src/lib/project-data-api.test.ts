import { describe, expect, it, vi } from "vitest"
import {
  bindClientProjectGroup,
  bindGroupConversationProject,
  listGroupConversationProjects,
  unbindClientProjectGroup,
  unbindGroupConversationProject,
} from "./project-data-api"

const row = { id: "p", name: "项目", description: "说明", avatar: "" }

describe("独立项目接口", () => {
  it("使用同源会话读取群关联，传递离页取消信号，仅返回展示字段", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        success: true,
        data: { projects: [{ ...row, extra: true }] },
      })
    )
    const signal = new AbortController().signal
    await expect(
      listGroupConversationProjects("a/b", signal, fetcher)
    ).resolves.toEqual([row])
    expect(fetcher).toHaveBeenCalledWith(
      "/api/client/v2/sync/groups/a%2Fb/projects",
      {
        method: "GET",
        credentials: "include",
        signal,
        cache: "no-store",
        redirect: "error",
      }
    )
  })
  it("拒绝异常的群项目列表，保留权限错误", async () => {
    const bad = vi.fn().mockResolvedValue(
      Response.json({
        success: true,
        data: { projects: [{ ...row, description: null }] },
      })
    )
    await expect(
      listGroupConversationProjects("g", undefined, bad)
    ).rejects.toThrow("响应格式不正确")
    const denied = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { success: false, error: { code: "conversation_unavailable" } },
          { status: 404 }
        )
      )
    await expect(
      listGroupConversationProjects("g", undefined, denied)
    ).rejects.toMatchObject({ code: "conversation_unavailable", status: 404 })
  })
  for (const operation of [
    bindClientProjectGroup,
    unbindClientProjectGroup,
    bindGroupConversationProject,
    unbindGroupConversationProject,
  ]) {
    it(
      operation.name + " 只接受明确成功的对象回执，异常不重放且保留明确拒绝",
      async () => {
        for (const response of [
          new Response("<html>登录</html>", {
            headers: { "Content-Type": "text/html" },
          }),
          new Response("{", {
            headers: { "Content-Type": "application/json" },
          }),
          new Response(null, { status: 204 }),
          ...[
            {},
            null,
            { data: {} },
            { success: true },
            { success: 1, data: {} },
            { success: true, data: null },
            { success: true, data: [] },
          ].map((value) => Response.json(value)),
        ]) {
          const fetcher = vi.fn().mockResolvedValue(response)
          await expect(operation("a", "b", fetcher)).rejects.toMatchObject({
            code: "unconfirmed",
          })
          expect(fetcher).toHaveBeenCalledTimes(1)
        }
        const network = vi.fn().mockRejectedValue(new TypeError("连接中断"))
        await expect(operation("a", "b", network)).rejects.toMatchObject({
          code: "unconfirmed",
        })
        expect(network).toHaveBeenCalledTimes(1)
        const denied = vi
          .fn()
          .mockResolvedValue(
            Response.json(
              { success: false, error: { code: "forbidden" } },
              { status: 403 }
            )
          )
        await expect(operation("a", "b", denied)).rejects.toMatchObject({
          code: "forbidden",
          status: 403,
        })
      }
    )
  }
  it("从项目和群两个方向发起的关联与解除各只提交一次", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(async () =>
        Response.json({ success: true, data: {} })
      )
    await bindClientProjectGroup("p", "g", fetcher)
    await unbindClientProjectGroup("p", "g", fetcher)
    await bindGroupConversationProject("g", "p", fetcher)
    await unbindGroupConversationProject("g", "p", fetcher)
    expect(fetcher.mock.calls).toEqual([
      [
        "/api/client/projects/p/groups/g",
        { method: "PUT", credentials: "include", redirect: "error" },
      ],
      [
        "/api/client/projects/p/groups/g",
        { method: "DELETE", credentials: "include", redirect: "error" },
      ],
      [
        "/api/client/conversations/g/projects/p",
        { method: "PUT", credentials: "include", redirect: "error" },
      ],
      [
        "/api/client/conversations/g/projects/p",
        { method: "DELETE", credentials: "include", redirect: "error" },
      ],
    ])
  })
})
