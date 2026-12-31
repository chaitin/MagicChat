import MarkdownIt from 'markdown-it'
/** Unknown/invalid bodies remain available on Message.body
 * and must be displayed using the server summary, with no active components. */
export type UIAlign = 'left' | 'center' | 'right'
export type UIChoiceColor = 'green' | 'blue' | 'purple' | 'amber' | 'red' | 'neutral'
export type UIChoice = {
  type: 'choice'
  title: string
  selection: 'single' | 'multiple'
  layout?: 'row' | 'column'
  submit_mode?: 'immediate' | 'confirm'
  options: { id: string; label: string; color?: UIChoiceColor }[]
}
export type UIContent =
  | { type: 'text' | 'markdown'; text: string; align?: UIAlign }
  | { type: 'image'; file_id: string; alt: string; width: number; height: number }
  | { type: 'link'; title: string; url: string; icon_file_id?: string; align?: UIAlign }
  | { type: 'button'; title: string; url: string; align?: UIAlign }
  | UIChoice
export type UIBlock = UIContent | { type: 'row'; items: UIContent[]; align?: UIAlign }
export type UIMessage = {
  type: 'ui'
  version: 1
  style?: {
    accent?: 'green' | 'blue' | 'purple' | 'amber' | 'neutral'
    density?: 'cozy' | 'compact'
  }
  blocks: UIBlock[]
}
export type UIChoiceSnapshot = { my_option_ids: string[] }
export type VerifiedUIChoice = {
  myOptionIds: string[]
  verifiedMyChoiceVersion: number
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const keys = (v: Record<string, unknown>, allowed: string) =>
  Object.keys(v).every((k) => allowed.split(' ').includes(k) && v[k] !== null)
const length = (v: string) => Array.from(v).length
const text = (v: unknown, max: number, multiline = false): v is string =>
  typeof v === 'string' &&
  v.trim().length > 0 &&
  length(v) <= max &&
  !(
    multiline
      ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u
      : /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u
  ).test(v) &&
  !hasUnpairedSurrogate(v)
const align = (v: unknown) => v === undefined || v === 'left' || v === 'center' || v === 'right'
const fileId = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)
const integer = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function hasUnpairedSurrogate(value: string) {
  for (const r of value) {
    const n = r.codePointAt(0)!
    if (n >= 0xd800 && n <= 0xdfff) return true
  }
  return false
}

export function uiLinkTarget(value: unknown): { url: string; hostname: string } | null {
  if (
    typeof value !== 'string' ||
    length(value) > 2048 ||
    !value.startsWith('https://') ||
    /[\s\u0000-\u001f\u007f-\u009f\\\u202a-\u202e\u2066-\u2069]/u.test(value) ||
    hasUnpairedSurrogate(value)
  )
    return null
  try {
    // Match Go PathUnescape: percent escapes encode bytes, including non-UTF-8
    // bytes. Reject malformed escapes and encoded controls/backslashes without
    // requiring the entire address to decode as Unicode (C1 uses UTF-8 C2 80-9F).
    if (
      /%(?![0-9a-f]{2})/i.test(value) ||
      /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)|%c2%[89][0-9a-f]/i.test(value)
    )
      return null
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password)
      return null
    return { url: parsed.href, hostname: parsed.hostname }
  } catch {
    return null
  }
}

/** Validate the entire tree before rendering any operation. Never filter invalid
 * blocks and keep the remaining controls: that can change the message's meaning. */
export function readUIMessage(value: unknown): UIMessage | null {
  if (
    !record(value) ||
    !keys(value, 'type version style blocks') ||
    value.type !== 'ui' ||
    value.version !== 1 ||
    !Array.isArray(value.blocks) ||
    value.blocks.length < 1 ||
    value.blocks.length > 20
  )
    return null
  try {
    if (
      Array.from(JSON.stringify(value)).reduce(
        (n, r) =>
          n +
          (r.codePointAt(0)! < 128
            ? 1
            : r.codePointAt(0)! < 2048
              ? 2
              : r.codePointAt(0)! < 65536
                ? 3
                : 4),
        0,
      ) > 32768
    )
      return null
  } catch {
    return null
  }
  if (value.style !== undefined) {
    if (
      !record(value.style) ||
      !keys(value.style, 'accent density') ||
      (value.style.accent !== undefined &&
        !['green', 'blue', 'purple', 'amber', 'neutral'].includes(String(value.style.accent))) ||
      (value.style.density !== undefined &&
        !['cozy', 'compact'].includes(String(value.style.density)))
    )
      return null
  }
  let count = 0,
    characters = 0,
    images = 0,
    icons = 0,
    choices = 0
  const markdownBudget = { nodes: 0 }
  const add = (v: unknown, max: number, multiline = false) => {
    if (!text(v, max, multiline)) return false
    characters += length(v)
    return true
  }
  const block = (v: unknown, inRow: boolean): boolean => {
    if (!record(v) || ++count > 20) return false
    switch (v.type) {
      case 'row':
        return (
          !inRow &&
          keys(v, 'type items align') &&
          align(v.align) &&
          Array.isArray(v.items) &&
          v.items.length >= 2 &&
          v.items.length <= 3 &&
          v.items.every((item) => block(item, true))
        )
      case 'text':
      case 'markdown':
        return (
          keys(v, 'type text align') &&
          align(v.align) &&
          add(v.text, 5000, true) &&
          (v.type !== 'markdown' || validateUIMarkdown(v.text as string, markdownBudget))
        )
      case 'image':
        return (
          keys(v, 'type file_id alt width height') &&
          ++images <= 3 &&
          fileId(v.file_id) &&
          add(v.alt, 160) &&
          integer(v.width) &&
          v.width > 0 &&
          integer(v.height) &&
          v.height > 0 &&
          v.width * v.height <= 16000000
        )
      case 'link':
      case 'button':
        return (
          keys(
            v,
            v.type === 'link' ? 'type title url icon_file_id align' : 'type title url align',
          ) &&
          align(v.align) &&
          add(v.title, v.type === 'link' ? 80 : 24) &&
          uiLinkTarget(v.url) !== null &&
          (v.icon_file_id === undefined || (++icons <= 5 && fileId(v.icon_file_id)))
        )
      case 'choice': {
        if (
          ++choices > 1 ||
          !keys(v, 'type title selection options layout submit_mode') ||
          !add(v.title, 200) ||
          (v.selection !== 'single' && v.selection !== 'multiple') ||
          (v.layout !== undefined && v.layout !== 'row' && v.layout !== 'column') ||
          (v.submit_mode !== undefined && v.submit_mode !== 'immediate' && v.submit_mode !== 'confirm') ||
          (v.selection === 'multiple' && v.submit_mode === 'immediate') ||
          !Array.isArray(v.options) ||
          v.options.length < 2 ||
          v.options.length > 20
        )
          return false
        const ids = new Set<string>()
        return v.options.every((o) => {
          if (
            !record(o) ||
            !keys(o, 'id label color') ||
            (o.color !== undefined && (typeof o.color !== 'string' || !['green', 'blue', 'purple', 'amber', 'red', 'neutral'].includes(o.color))) ||
            typeof o.id !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,64}$/.test(o.id) ||
            ids.has(o.id) ||
            !add(o.label, 200)
          )
            return false
          ids.add(o.id)
          return true
        })
      }
      default:
        return false
    }
  }
  // Only static stored bodies can contain the bounded formatting added when
  // the server converts a choice (mode suffix plus twenty bullet/newline pairs).
  return value.blocks.every((v) => block(v, false)) && characters <= 8000 + (choices === 0 ? 64 : 0)
    ? (value as UIMessage)
    : null
}

export function uiContents(body: UIMessage): UIContent[] {
  return body.blocks.flatMap((b) => (b.type === 'row' ? b.items : [b]))
}
export function uiChoice(body: UIMessage): UIChoice | undefined {
  return uiContents(body).find((b): b is UIChoice => b.type === 'choice')
}
export function uiAttachmentIds(body: UIMessage): string[] {
  return uiContents(body).flatMap((b) =>
    b.type === 'image' ? [b.file_id] : b.type === 'link' && b.icon_file_id ? [b.icon_file_id] : [],
  )
}
export function uiPublicText(body: UIMessage): string {
  return uiContents(body)
    .map((b) => {
      switch (b.type) {
        case 'text':
        case 'markdown':
          return b.text
        case 'image':
          return b.alt
        case 'link':
        case 'button':
          return `${b.title}\n${b.url}`
        case 'choice':
          return [b.title, ...b.options.map((o) => o.label)].join('\n')
      }
    })
    .join('\n')
}
export function readUIChoiceSnapshot(
  value: unknown,
  definition: UIChoice,
): UIChoiceSnapshot | null {
  if (!record(value) || !keys(value, 'my_option_ids') || !Array.isArray(value.my_option_ids))
    return null
  const ids = value.my_option_ids
  if (
    new Set(ids).size !== ids.length ||
    (definition.selection === 'single' && ids.length > 1) ||
    ids.some((id) => !definition.options.some((o) => o.id === id))
  )
    return null
  return { my_option_ids: definition.options.filter((o) => ids.includes(o.id)).map((o) => o.id) }
}
export function readMyChoiceVersion(value: unknown): number | undefined {
  return integer(value) ? value : undefined
}

export type UIChoiceView = {
  answer: string[]
  pending?: string[]
  status: 'loading' | 'ready' | 'confirming' | 'unavailable'
}
export function uiChoiceView(row: Record<string, unknown>): UIChoiceView | undefined {
  const body = readUIMessage(row.body)
  const definition = body && uiChoice(body)
  if (!definition || row.revoked || row.revoked_at) return undefined
  const answer = readUIChoiceSnapshot(row.choice, definition)?.my_option_ids ?? []
  const pending = readUIChoiceSnapshot(
    { my_option_ids: row.ui_choice_pending },
    definition,
  )?.my_option_ids
  return {
    answer,
    ...(pending?.length && !answer.length ? { pending } : {}),
    status:
      pending?.length && !answer.length
        ? 'confirming'
        : row.ui_choice_needs_verification !== true &&
            typeof row.verified_my_choice_version === 'number' &&
            (typeof row.required_my_choice_version !== 'number' ||
              row.verified_my_choice_version >= row.required_my_choice_version)
          ? 'ready'
          : 'loading',
  }
}

const uiMarkdownOptions = { html: true, linkify: false, typographer: false, maxNesting: 64 }
const uiMarkdown = new MarkdownIt(uiMarkdownOptions)
// Validate the supplied destination before any parser repairs malformed escapes.
// uiLinkTarget performs the shared URL checks and normalization when opening it.
uiMarkdown.normalizeLink = (url) => url
const uiMarkdownTokens = new Set([
  'paragraph',
  'heading',
  'bullet_list',
  'ordered_list',
  'list_item',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'strong',
  'em',
  's',
  'link',
  'inline',
  'text',
  'softbreak',
  'hardbreak',
  'fence',
  'code_block',
  'code_inline',
  'hr',
])
export function validateUIMarkdown(source: string, budget = { nodes: 0 }): boolean {
  try {
    // Both parsers count the document and semantic elements. Text is bounded
    // separately; inline/thead/tbody are markdown-it-only grouping wrappers.
    if (++budget.nodes > 1000) return false
    const check = (tokens: ReturnType<MarkdownIt['parse']>, level: number): boolean => {
      let depth = level
      for (const token of tokens) {
        const type = token.type.replace(/_(open|close)$/, '')
        if (!uiMarkdownTokens.has(type)) return false
        if (type === 'inline') {
          if (token.children && !check(token.children, depth)) return false
          continue
        }
        if (['thead', 'tbody', 'text', 'softbreak', 'hardbreak'].includes(type)) continue
        if (token.nesting === -1) {
          depth--
          continue
        }
        if (++budget.nodes > 1000 || depth + 1 > 16) return false
        if (
          token.type === 'link_open' &&
          (token.markup === 'autolink' || !uiLinkTarget(token.attrGet('href')))
        )
          return false
        if (token.children && !check(token.children, depth + 1)) return false
        if (token.nesting === 1) depth++
      }
      return true
    }
    return check(uiMarkdown.parse(source, {}), 1)
  } catch {
    return false
  }
}

export function parseUIMarkdown(source: string) {
  return uiMarkdown.parse(source, {})
}
