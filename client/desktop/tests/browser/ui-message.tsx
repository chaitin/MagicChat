import { useState } from "react"
import { createRoot } from "react-dom/client"
import { UIMessageCard } from "../../src/renderer/features/chat/ui-message"
import { MeetingsHome } from "../../src/renderer/features/rtc/meetings-home"
import "../../src/renderer/styles.css"
import { RTCProvider } from "../../src/renderer/features/rtc/rtc-provider"
Object.assign(window, {
  desktop: {
    accountData: { onChanged: () => () => {} },
    openMeeting: async (value: unknown) => {
      window.dispatchEvent(new CustomEvent("qa-meeting", { detail: value }))
      return { ok: true }
    },
  },
})
function Fixture() {
  const [mode, setMode] = useState("confirm"),
    [horizontal, setHorizontal] = useState(true),
    [answer, setAnswer] = useState<string[]>([]),
    [count, setCount] = useState(0),
    [action] = useState("")
  return (
    <div
      style={{
        minHeight: "100vh",
        background: "var(--background)",
        color: "var(--foreground)",
      }}
    >
      <nav style={{ display: "flex", flexWrap: "wrap", gap: 12, padding: 16 }}>
        {["confirm", "immediate", "multiple", "meetings"].map((value) => (
          <button
            key={value}
            onClick={() => {
              setMode(value)
              setAnswer([])
              setCount(0)
            }}
          >
            {value}
          </button>
        ))}
        <button onClick={() => setHorizontal(!horizontal)}>排列</button>
        <button
          onClick={() => document.documentElement.classList.toggle("dark")}
        >
          主题
        </button>
      </nav>
      {mode === "meetings" ? (
        <RTCProvider
          targetId="fixture"
          request={async <T,>() =>
            ({ enabled: true, url: "https://example.invalid" }) as T
          }
        >
          <MeetingsHome />
        </RTCProvider>
      ) : (
        <div style={{ padding: 16, maxWidth: 460 }}>
          <UIMessageCard
            key={mode}
            body={{
              type: "ui",
              version: 1,
              blocks: [
                {
                  type: "choice",
                  title: "选择发布时间",
                  selection: mode === "multiple" ? "multiple" : "single",
                  layout: horizontal ? "row" : "column",
                  submit_mode: mode === "immediate" ? "immediate" : "confirm",
                  options: Array.from({ length: 12 }, (_, i) => ({
                    id: `o${i}`,
                    color: i === 0 ? "green" : i === 1 ? "red" : i === 2 ? "blue" : i === 3 ? "amber" : i === 4 ? "purple" : i === 5 ? "neutral" : undefined,
                    label:
                      i === 11
                        ? "这个比较长的选项需要完整换行显示，不应溢出卡片"
                        : `选项${i + 1}`,
                  })),
                },
              ],
            }}
            messageId={mode}
            choice={{ answer, status: "ready" }}
            onSubmitChoice={async (ids) => {
              setCount((n) => n + 1)
              setAnswer(ids)
            }}
          />
          <p role="status">
            提交次数：{count}；答案：{answer.join(",")}
          </p>
        </div>
      )}
      {!!action && <p role="status">{action}</p>}
    </div>
  )
}
createRoot(document.getElementById("root")!).render(<Fixture />)
