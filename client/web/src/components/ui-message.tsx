import { uiLayout } from "../../../shared/ui-message"
import { useAttachmentUrl } from "@/sdk/use-attachment-url"
import { useEffect, useState, type CSSProperties, type ReactNode } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  readUIMessage,
  uiLinkTarget,
  type UIMessage,
  type UIContent,
  type UIChoice,
  type UIChoiceView,
} from "../../../sdk/typescript/ui-message.ts"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"

const accents = {
  green: "#166534",
  blue: "#1e40af",
  purple: "#6b21a8",
  amber: "#854d0e",
  neutral: "#374151",
}

export function UIMessageCard({
  body,
  messageId,
  currentUserId = "",
  targetId = "",
  canRespond = true,
  choice,
  onSubmitChoice,
}: {
  body: UIMessage & { summary?: string }
  conversationId?: string
  messageId?: string
  choice?: UIChoiceView
  onSubmitChoice?: (optionIds: string[]) => Promise<unknown>
  canRespond?: boolean
  currentUserId?: string
  targetId?: string
}) {
  const { summary, ...raw } = body
  const valid = readUIMessage(raw)
  const [target, setTarget] = useState<ReturnType<typeof uiLinkTarget>>(null)
  const [openError, setOpenError] = useState("")
  if (!valid) return <span>{summary || "暂不支持查看该消息"}</span>
  const density = valid.style?.density ?? "cozy"
  const accent = accents[valid.style?.accent ?? "green"]
  const open = (url: string) => {
    setOpenError("")
    setTarget(uiLinkTarget(url))
  }
  const render = (b: UIContent, key: number): ReactNode => {
    const textAlign =
      b.type === "image" || b.type === "choice"
        ? "left"
        : (b.align ??
          (b.type === "link" || b.type === "button" ? "center" : "left"))
    switch (b.type) {
      case "text":
        return (
          <div
            key={key}
            style={{
              textAlign,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            {b.text}
          </div>
        )
      case "markdown":
        return (
          <div
            key={key}
            className="min-w-0 overflow-hidden [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_h1]:text-xl [&_h2]:text-lg [&_h3]:font-semibold [&_ol]:list-inside [&_ol]:list-decimal [&_p]:my-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:text-left [&_pre]:whitespace-pre [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_td]:p-1 [&_th]:p-1 [&_ul]:list-inside [&_ul]:list-disc"
            style={{ textAlign, overflowWrap: "anywhere" }}
          >
            <ReactMarkdown
              skipHtml
              remarkPlugins={[
                [remarkGfm, { singleTilde: false }],
                () => (tree: MarkdownNode) =>
                  disableAutomaticLinks(tree, b.text),
              ]}
              allowedElements={[
                "a",
                "p",
                "br",
                "strong",
                "em",
                "del",
                "h1",
                "h2",
                "h3",
                "h4",
                "h5",
                "h6",
                "ul",
                "ol",
                "li",
                "blockquote",
                "hr",
                "pre",
                "code",
                "table",
                "thead",
                "tbody",
                "tr",
                "th",
                "td",
                "input",
              ]}
              urlTransform={(url) => uiLinkTarget(url)?.url ?? ""}
              components={{
                input: ({ checked }) => (
                  <input
                    type="checkbox"
                    checked={Boolean(checked)}
                    disabled
                    readOnly
                    aria-label={checked ? "已完成" : "待办"}
                  />
                ),
                a: ({ href, children }) => (
                  <button
                    type="button"
                    className="cursor-pointer underline"
                    style={{
                      color: "var(--xgui-link, var(--weui-link, #2563eb))",
                    }}
                    onClick={() => href && open(href)}
                  >
                    {children}
                  </button>
                ),
              }}
            >
              {b.text}
            </ReactMarkdown>
          </div>
        )
      case "image":
        return (
          <UIAsset
            key={`${targetId}/${currentUserId}/${key}`}
            fileId={b.file_id}
            alt={b.alt}
            width={b.width}
            height={b.height}
            targetId={targetId}
          />
        )
      case "link":
      case "button":
        return (
          <button
            key={key}
            type="button"
            onClick={() => open(b.url)}
            className="flex w-full cursor-pointer items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{
              minHeight: uiLayout.minTarget,
              minWidth: Math.min(uiLayout.minTarget, uiLayout.minItemWidth),
              gap: 8,
              padding: "8px 12px",
              justifyContent:
                textAlign === "left"
                  ? "flex-start"
                  : textAlign === "right"
                    ? "flex-end"
                    : "center",
              textAlign,
              border: "1px solid currentColor",
              ...(b.type === "button"
                ? { color: "white", background: accent }
                : {}),
            }}
          >
            {b.type === "link" && b.icon_file_id ? (
              <UIAsset
                key={`${targetId}/${currentUserId}/${b.icon_file_id}`}
                fileId={b.icon_file_id}
                alt=""
                icon
                targetId={targetId}
              />
            ) : null}
            <span style={{ overflowWrap: "anywhere" }}>{b.title}</span>
          </button>
        )
      case "choice":
        return (
          <UIChoiceControl
            key={`${targetId}/${currentUserId}/${key}`}
            definition={b}
            view={choice}
            onSubmit={onSubmitChoice}
            messageId={messageId}
            accent={accent}
            canRespond={canRespond}
          />
        )
    }
  }
  return (
    <section
      aria-label="应用消息"
      data-slot="ui-message"
      className="max-w-full min-w-0 rounded-lg bg-background text-foreground"
      style={{
        width: uiLayout.maxWidth,
        boxSizing: "border-box",
        padding: uiLayout.padding[density],
        display: "flex",
        flexDirection: "column",
        gap: density === "compact" ? 10 : 14,
        fontSize: "0.9375rem",
        lineHeight: 1.55,
      }}
    >
      {valid.blocks.map((b, i) =>
        b.type === "row" ? (
          <div
            key={i}
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              minWidth: 0,
              justifyContent:
                b.align === "center"
                  ? "center"
                  : b.align === "right"
                    ? "flex-end"
                    : "flex-start",
            }}
          >
            {b.items.map((item, j) => (
              <div
                key={j}
                style={{
                  flex: "0 1 auto",
                  minWidth: "min(112px, 100%)",
                  maxWidth: "100%",
                }}
              >
                {render(item, j)}
              </div>
            ))}
          </div>
        ) : (
          render(b, i)
        )
      )}
      <Dialog
        open={Boolean(target)}
        onOpenChange={(value) => {
          if (!value) setTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>打开外部链接</DialogTitle>
            <DialogDescription>请确认目标网站和完整地址</DialogDescription>
          </DialogHeader>
          <strong className="break-all">{target?.hostname}</strong>
          <div className="max-h-48 overflow-auto break-all select-text">
            {target?.url}
          </div>
          {openError && <p role="alert">{openError}</p>}
          <div className="flex justify-end gap-3">
            <button
              type="button"
              className="min-h-11 px-3"
              onClick={() => setTarget(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="min-h-11 rounded-md px-4 text-white"
              style={{ background: accent }}
              onClick={() => {
                if (!target) return
                void (async () => {
                  try {
                    window.open(target.url, "_blank", "noopener,noreferrer")
                    setTarget(null)
                  } catch {
                    setOpenError("无法打开链接，请重试")
                  }
                })()
              }}
            >
              打开浏览器
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  )
}

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  position?: { start: { offset?: number } }
}
function disableAutomaticLinks(node: MarkdownNode, source: string) {
  if (!node.children) return
  node.children = node.children.map((child) => {
    if (
      child.type === "link" &&
      source[child.position?.start.offset ?? -1] !== "["
    )
      return {
        type: "text",
        value: child.children?.map((v) => v.value ?? "").join("") ?? "",
      }
    disableAutomaticLinks(child, source)
    return child
  })
}

function UIChoiceControl({
  definition,
  view = { answer: [], status: "unavailable" },
  onSubmit,
  messageId,
  accent,
  canRespond,
}: {
  canRespond: boolean
  definition: UIChoice
  view?: UIChoiceView
  onSubmit?: (optionIds: string[]) => Promise<unknown>
  messageId?: string
  accent: string
}) {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  const [draft, setDraft] = useState<string[]>([])
  const selected = view.answer.length ? view.answer : (view.pending ?? draft)
  const locked =
    !canRespond ||
    !onSubmit ||
    !messageId ||
    submitting ||
    view.status !== "ready" ||
    view.answer.length > 0
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="mb-2 font-semibold">{definition.title}</legend>
      {definition.options.map((o) => (
        <label
          key={o.id}
          className="flex min-h-11 cursor-pointer items-start gap-2 py-2"
        >
          <input
            className="mt-1 shrink-0"
            style={{ accentColor: accent }}
            disabled={locked}
            type={definition.selection === "single" ? "radio" : "checkbox"}
            name={`ui-choice-${messageId}`}
            checked={selected.includes(o.id)}
            onChange={() =>
              setDraft(
                definition.selection === "single"
                  ? [o.id]
                  : selected.includes(o.id)
                    ? selected.filter((id) => id !== o.id)
                    : [...selected, o.id]
              )
            }
          />
          <span className="break-words">{o.label}</span>
        </label>
      ))}
      <p role="status">
        {view.answer.length
          ? "已提交选择"
          : view.status === "confirming"
            ? "正在确认"
            : submitting
              ? "提交中…"
              : view.status === "unavailable"
                ? "选择不可用"
                : view.status === "loading"
                  ? "正在同步选择…"
                  : ""}
      </p>
      {error && <p role="alert">{error}</p>}
      {!view.answer.length &&
      onSubmit &&
      messageId &&
      view.status !== "unavailable" ? (
        <button
          type="button"
          disabled={
            !canRespond ||
            view.status === "loading" ||
            submitting ||
            !selected.length
          }
          className="mt-2 min-h-11 rounded-md px-4 text-white disabled:opacity-50"
          style={{ background: accent }}
          onClick={() => {
            setSubmitting(true)
            setError("")
            void onSubmit(selected)
              .catch(() => setError("提交结果未确认，请重试原选择"))
              .finally(() => setSubmitting(false))
          }}
        >
          {view.status === "confirming" ? "重试原选择" : "提交选择"}
        </button>
      ) : null}
    </fieldset>
  )
}

function UIAsset({
  fileId,
  alt,
  width,
  height,
  icon = false,
  targetId,
}: {
  fileId: string
  alt: string
  width?: number
  height?: number
  icon?: boolean
  targetId: string
}) {
  const [failed, setFailed] = useState(false)
  const [preview, setPreview] = useState(false)
  const [src, setSrc] = useState<string>()
  const acquire = useAttachmentUrl(fileId)
  useEffect(() => {
    let live = true
    setSrc(undefined)
    setFailed(false)
    void acquire()
      .then((uri) => {
        if (live) setSrc(uri)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [acquire, targetId])
  const style: CSSProperties = icon
    ? { width: 32, height: 32, objectFit: "contain", flexShrink: 0 }
    : {
        width: "100%",
        maxHeight: 360,
        aspectRatio: width && height ? `${width}/${height}` : undefined,
        objectFit: "contain",
      }
  if (failed || !src)
    return icon ? (
      <span aria-hidden style={{ width: 32, height: 32, flexShrink: 0 }}>
        ↗
      </span>
    ) : (
      <div role="img" aria-label={alt} className="rounded border p-3">
        {alt}
      </div>
    )
  const image = (
    <img
      src={src}
      alt={alt}
      style={style}
      onError={() => setFailed(true)}
      referrerPolicy="no-referrer"
    />
  )
  return icon ? (
    image
  ) : (
    <>
      <button
        type="button"
        className="block w-full cursor-zoom-in"
        aria-label={`查看完整图片：${alt}`}
        onClick={() => setPreview(true)}
      >
        {image}
      </button>
      <Dialog open={preview} onOpenChange={setPreview}>
        <DialogContent className="max-h-[90vh] overflow-auto">
          <DialogHeader>
            <DialogTitle>{alt}</DialogTitle>
          </DialogHeader>
          <img
            src={src}
            alt={alt}
            className="h-auto w-full object-contain"
            referrerPolicy="no-referrer"
          />
        </DialogContent>
      </Dialog>
    </>
  )
}
