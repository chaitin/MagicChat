import { act, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { SdkContext } from "@/sdk/context"
import { WorkspaceContext } from "@/lib/workspace-context"
import type { Session } from "@/sdk/runtime"
import { ProfileAvatarImage } from "./profile-avatar-image"

vi.mock("@/components/ui/avatar", () => ({
  AvatarImage: (props: React.ComponentProps<"img">) => <img {...props} />,
}))

function session(id: string, get: (...args: unknown[]) => unknown) {
  return {
    identity: { user: { id } },
    client: { avatars: { async acquire(...args:unknown[]){
      const avatar = await get(...args)
      return avatar && typeof avatar === "object" ? { release: async () => {}, ...avatar } : null
    } }, subscribe: () => () => {} },
  } as unknown as Session
}

it("切换或卸载时归还仍在显示及迟到的头像句柄", async () => {
  const releaseA = vi.fn(async () => {})
  const releaseB = vi.fn(async () => {})
  let finish!: () => void
  const acquire = vi.fn().mockResolvedValueOnce({ localUri: "blob:first", release:releaseA }).mockImplementationOnce(() => new Promise(resolve=>{
    finish=()=>resolve({localUri:"blob:late",release:releaseB})
  }))
  const sdk=session("a", acquire)
  const view=(id:string)=><SdkContext.Provider value={sdk}><ProfileAvatarImage ownerId={id} src={"/"+id} alt="头像" /></SdkContext.Provider>
  const {rerender,unmount}=render(view("one"))
  await act(async()=>{})
  expect(releaseA).not.toHaveBeenCalled()
  rerender(view("two"))
  expect(releaseA).toHaveBeenCalledTimes(1)
  unmount()
  await act(async()=>finish())
  expect(releaseB).toHaveBeenCalledTimes(1)
})

it("群列表无需成员资料，换图期间保留同群旧图，清空后立即隐藏", async () => {
  let finish!: (value: { localUri: string }) => void
  const get = vi
    .fn()
    .mockResolvedValueOnce({ localUri: "blob:first" })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
  const sdk = session("a", get)
  const view = (src: string) => (
    <SdkContext.Provider value={sdk}>
      <ProfileAvatarImage ownerKind="group" ownerId="g" alt="群" src={src} />
    </SdkContext.Provider>
  )
  const { rerender } = render(view("/first"))
  await act(async () => {})
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:first")
  rerender(view("/second"))
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:first")
  await act(async () => finish({ localUri: "blob:second" }))
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:second")
  rerender(view(""))
  expect(screen.getByRole("img")).not.toHaveAttribute("src", "blob:second")
})

it("重连后重试失败和旧图，拿到新图后停止监听", async () => {
  const get = vi
    .fn()
    .mockRejectedValueOnce({ code: "offline" })
    .mockResolvedValueOnce({ localUri: "blob:old", stale: true })
    .mockResolvedValueOnce({ localUri: "blob:new" })
  const sdk = session("a", get)
  let ready!: () => void
  const stop = vi.fn()
  sdk.client.subscribe = (listener) => {
    ready = () => listener({ name: "connection.changed", data: "ready" })
    return stop
  }
  render(
    <SdkContext.Provider value={sdk}>
      <ProfileAvatarImage ownerKind="group" ownerId="g" alt="群" src="/group" />
    </SdkContext.Provider>
  )
  await act(async () => {})
  await act(async () => ready())
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:old")
  expect(stop).not.toHaveBeenCalled()
  await act(async () => ready())
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:new")
  expect(stop).toHaveBeenCalledOnce()
})

it("只响应同一群的缓存更新，未命中保留旧图，命中后不再下载", async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce({ localUri: "blob:old", stale: true })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ localUri: "blob:new" })
  const sdk = session("a", get)
  let changed!: (kind: "group" | "user", id: string) => void
  const stop = vi.fn()
  sdk.client.subscribe = (listener) => {
    changed = (kind, id) =>
      listener({ name: "avatar.changed", data: { kind, id } })
    return stop
  }
  render(
    <SdkContext.Provider value={sdk}>
      <ProfileAvatarImage ownerKind="group" ownerId="g" alt="群" src="/group" />
    </SdkContext.Provider>
  )
  await act(async () => {
    changed("user", "g")
    changed("group", "other")
  })
  expect(get).toHaveBeenCalledOnce()
  await act(async () => changed("group", "g"))
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:old")
  await act(async () => changed("group", "g"))
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:new")
  expect(get.mock.calls.slice(1)).toEqual([
    ["group", "g", { cacheOnly: true }],
    ["group", "g", { cacheOnly: true }],
  ])
  expect(stop).toHaveBeenCalledOnce()
})

it("切换账号后忽略旧账号迟到的群头像", async () => {
  let resolve!: (value: { localUri: string }) => void
  const old = vi.fn(
    () =>
      new Promise<{ localUri: string }>((done) => {
        resolve = done
      })
  )
  const current = vi.fn().mockResolvedValue({ localUri: "blob:new" })
  const view = (sdk: Session) => (
    <SdkContext.Provider value={sdk}>
      <ProfileAvatarImage ownerKind="group" ownerId="g" alt="群" src="/group" />
    </SdkContext.Provider>
  )
  const { rerender } = render(view(session("a", old)))
  expect(screen.getByRole("img")).not.toHaveAttribute("src")
  rerender(view(session("b", current)))
  await act(async () => resolve({ localUri: "blob:old" }))
  expect(current).toHaveBeenCalledWith("group", "g")
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:new")
})

it("只有独立工作区可直显原图，聊天读取失败时不回退、不透传业务属性", async () => {
  const image = <ProfileAvatarImage ownerId="u" alt="用户" src="/user" />
  const { rerender } = render(
    <WorkspaceContext.Provider value>{image}</WorkspaceContext.Provider>
  )
  expect(screen.getByRole("img")).toHaveAttribute("src", "/user")
  const get = vi.fn().mockRejectedValue(new Error("离线"))
  await act(async () =>
    rerender(
      <SdkContext.Provider value={session("a", get)}>
        {image}
      </SdkContext.Provider>
    )
  )
  expect(get).toHaveBeenCalledWith("user", "u")
  expect(screen.getByRole("img")).not.toHaveAttribute("src")
  expect(screen.getByRole("img")).not.toHaveAttribute("ownerId")
})

it("缺少实体编号不会请求原图，本地裁剪预览不联网", () => {
  const get = vi.fn()
  render(
    <SdkContext.Provider value={session("a", get)}>
      <ProfileAvatarImage ownerId={undefined} alt="未知" src="/user" />
      <ProfileAvatarImage
        ownerId="a"
        alt="预览"
        localPreview
        src="data:image/webp;base64,YQ=="
      />
    </SdkContext.Provider>
  )
  expect(screen.getByAltText("未知")).not.toHaveAttribute("src")
  expect(screen.getByAltText("预览")).toHaveAttribute(
    "src",
    "data:image/webp;base64,YQ=="
  )
  expect(get).not.toHaveBeenCalled()
})
