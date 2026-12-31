export type DocumentFormat =
  | 'document'
  | 'rich'
  | 'spreadsheet'
  | 'presentation'
  | 'markdown'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'md'
  | 'pdf'
  | 'diagram'
export type DocumentSource = 'native' | 'upload'
export type DocumentCardMetadata = {
  format?: DocumentFormat
  source?: DocumentSource
}

const formats = new Set([
  'document',
  'rich',
  'spreadsheet',
  'presentation',
  'markdown',
  'docx',
  'xlsx',
  'pptx',
  'md',
  'pdf',
  'diagram',
])
export function normalizeDocumentCardMetadata(value: unknown): DocumentCardMetadata {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  const format =
    typeof raw.format === 'string' ? raw.format.trim().toLowerCase().replace(/^\./, '') : ''
  if (!formats.has(format)) return {}
  return {
    format: format as DocumentFormat,
    ...(raw.source === 'native' || raw.source === 'upload' ? { source: raw.source } : {}),
  }
}
