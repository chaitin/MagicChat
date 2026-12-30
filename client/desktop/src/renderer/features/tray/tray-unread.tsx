import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { EntityAvatar } from "@/components/avatar/entity-avatar"
import { Badge } from "@/components/ui/badge"
import icon from "../../assets/app-icon.png"
import {
  trayLayout,
  type TrayUnreadBridge,
  type TrayUnreadState,
  type TrayUnreadRow,
} from "../../../shared/tray-unread"

function UnreadAvatar({
  row,
  bridge,
  dark,
}: {
  row: TrayUnreadRow
  bridge: TrayUnreadBridge
  dark: boolean
}) {
  const element = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<string | null>(null)
  useEffect(() => {
    if (!row.avatar) return
    let live = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!live || !entry.isIntersecting) return
      observer.disconnect()
      void bridge
        .avatar(row.key)
        .then((url) => {
          if (live) setImage(url)
        })
        .catch(() => {})
    })
    observer.observe(element.current!)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [bridge, row.avatar, row.key])
  return (
    <span ref={element} className="flex shrink-0" aria-hidden>
      <EntityAvatar
        id={row.key}
        targetId=""
        theme={dark ? "dark" : "light"}
        type={row.kind === "direct" ? "user" : row.kind}
        size={36}
        className="rounded-[9px]"
        renderImage={(fallback) =>
          image ? (
            <img
              alt=""
              draggable={false}
              className="size-full object-cover"
              src={image}
              onError={() => setImage(null)}
            />
          ) : (
            fallback
          )
        }
      />
    </span>
  )
}

export default function TrayUnread({ bridge }: { bridge: TrayUnreadBridge }) {
  const [state, setState] = useState<TrayUnreadState | null>(null)
  const [systemDark, setSystemDark] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  )
  useLayoutEffect(() => {
    document.body.style.backgroundColor = "transparent"
    document.title = "即应 · 未读消息"
    const media = matchMedia("(prefers-color-scheme: dark)")
    const update = () => setSystemDark(media.matches)
    media.addEventListener("change", update)
    const stop = bridge.subscribe(setState)
    return () => {
      stop()
      media.removeEventListener("change", update)
    }
  }, [bridge])
  const dark = state?.theme === "dark" || (state?.theme === "system" && systemDark)
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark)
    document.documentElement.style.colorScheme = dark ? "dark" : "light"
  }, [dark])
  if (!state?.rows.length) return null
  return (
    <main
      aria-label="即应未读消息"
      style={{ inset: trayLayout.inset }}
      className="fixed flex flex-col overflow-hidden rounded-[10px] bg-xgui-background-1 pb-[6px] text-foreground shadow-[0_2px_8px_#0002] ring-1 ring-black/20 dark:ring-white/20"
    >
      <header className="flex h-[34px] shrink-0 items-center justify-between px-3 text-[13px]">
        <span className="flex items-center gap-1 font-medium text-muted-foreground">
          <img src={icon} draggable={false} className="size-4" alt="" />
          即应
        </span>
        {state.flashing && (
          <button
            type="button"
            className="cursor-pointer text-xgui-link"
            onClick={() => bridge.silence()}
          >
            取消闪动
          </button>
        )}
      </header>
      <ul className="min-h-0 overflow-y-auto overscroll-contain px-1.5 [scrollbar-width:thin]">
        {state.rows.map((row) => (
          <li key={row.key}>
            <button
              type="button"
              aria-label={row.title + "，" + row.count + " 条未读"}
              style={{ height: trayLayout.row }}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm hover:bg-foreground/5 active:bg-foreground/10"
              onClick={() => bridge.open(row.key)}
            >
              <UnreadAvatar row={row} bridge={bridge} dark={dark} />
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              <Badge
                aria-hidden
                className="min-w-5 rounded-full border-0 bg-xgui-foreground-3 px-1.5 text-foreground/80 tabular-nums"
              >
                {row.count > 99 ? "99+" : row.count}
              </Badge>
            </button>
          </li>
        ))}
      </ul>
    </main>
  )
}
