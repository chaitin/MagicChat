import { parseContactLink } from "../../../../shared/contact-links.ts"
import { parseTaskLink } from "../../../../shared/task-links.ts"
import { parseDocumentLink } from "../../../../shared/document-workspace.ts"
import { normalizeMeetingReference } from "../../../../shared/meeting-reference.ts"
import { normalizeDocumentCardMetadata } from "../../../../sdk/typescript/document-card.ts"
import { isSafeWebUrl } from "../../shared/desktop.ts"
import { normalizeSingleLinkMessageURL, projectIdFromCardURL } from "../../shared/message-link.ts"
import type { RichBody } from "../../shared/sdk-chat.ts"

type Link = { type: "link"; url: string; title?: string }

function webAddress(url: string) {
  return /^https?:\/\//i.test(url) && !/[\s\\\p{Cc}]/u.test(url) && isSafeWebUrl(url)
}

export function draftLink(message: string) {
  const url = normalizeSingleLinkMessageURL(message)
  if (url && webAddress(url)) return { type: "link" as const, url }
}

// 普通消息、转发子项和本地队列共用同一白名单。只接受 SDK 已解析的正文，
// 不把原始记录、任意协议或任意站内路径交给渲染进程。
export function richBody(body: RichBody | Link): RichBody | undefined {
  switch (body.type) {
    case "ui":
      return body
    case "link":
      if (webAddress(body.url))
        return { type: "link", title: body.title || body.url, url: body.url }
      return
    case "card": {
      const { title, description, url } = body
      const rtc = normalizeMeetingReference(body.rtc)
      if (
        webAddress(url) ||
        parseDocumentLink(url) ||
        (rtc && url === `/meetings/${rtc.session_id}`) ||
        parseContactLink(url) ||
        parseTaskLink(url) ||
        projectIdFromCardURL(url)
      )
        return { type: "card", title, description, url, ...normalizeDocumentCardMetadata(body), ...(rtc ? { rtc } : {}) }
      return
    }
    case "choice":
      return {
        type: "choice",
        content: body.content,
        contentType: body.contentType,
        selection: body.selection,
        options: body.options.map(({ id, label }) => ({ id, label })),
      }
    case "chart": {
      const { chartType, title, description, data } = body
      return { type: "chart", chartType, title, description, data }
    }
  }
}
