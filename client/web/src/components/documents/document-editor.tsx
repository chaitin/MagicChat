import * as React from "react"
import Collaboration from "@tiptap/extension-collaboration"
import CollaborationCaret from "@tiptap/extension-collaboration-caret"
import Highlight from "@tiptap/extension-highlight"
import Placeholder from "@tiptap/extension-placeholder"
import TaskList from "@tiptap/extension-task-list"
import TextAlign from "@tiptap/extension-text-align"
import type * as Y from "yjs"
import { TableKit } from "@tiptap/extension-table"
import { Color, TextStyle } from "@tiptap/extension-text-style"
import { EditorContent, useEditor } from "@tiptap/react"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import { DocumentBlockBackground } from "@/components/documents/document-block-background-extension"
import { DocumentHorizontalRule } from "@/components/documents/document-horizontal-rule-extension"
import { DocumentImage } from "@/components/documents/document-image-extension"
import { DocumentImageResolutionContext } from "@/components/documents/document-image-resolution"
import { DocumentStarterKit } from "@/components/documents/document-inline-code-extension"
import { DocumentTaskItem } from "@/components/documents/document-task-item-extension"
import { PreserveTableCellTypeOnPaste } from "@/components/documents/document-table-paste-extension"
import { sanitizeDocumentPasteHTML } from "@/components/documents/document-paste-sanitizer"
import { useDocumentImageResolutions } from "@/components/documents/use-document-image-resolutions"
import {
  safePresenceColor,
  type DocumentPresenceUser,
} from "@/lib/document-presence"
import { DocumentDecorations } from "@/features/documents/editor/decorations"
import { DocumentBlockHandle } from "@/features/documents/editor/block-handle"
import { DocumentTableMenu } from "@/features/documents/editor/table-menu"
import { DocumentToolbar } from "@/features/documents/editor/toolbar"
import { documentColors } from "@/features/documents/editor/colors"
import "./document-editor.css"

export function DocumentEditor({
  collaborationDocument,
  collaborationProvider,
  collaborationUser,
  onTitleBlur,
  onTitleChange,
  title,
}: {
  collaborationDocument: Y.Doc
  collaborationProvider: HocuspocusProvider
  collaborationUser: DocumentPresenceUser
  onTitleBlur?: () => void
  onTitleChange: (title: string) => void
  title: string
}) {
  const editor = useEditor(
    {
      editorProps: {
        attributes: {
          "aria-label": "文档正文",
          class: "document-editor-content",
        },
        transformPastedHTML: sanitizeDocumentPasteHTML,
      },
      extensions: [
        DocumentStarterKit.configure({
          heading: { levels: [1, 2, 3] },
          horizontalRule: false,
          link: { openOnClick: false },
          undoRedo: false,
        }),
        Collaboration.configure({
          fragment: collaborationDocument.getXmlFragment("body"),
        }),
        CollaborationCaret.configure({
          provider: collaborationProvider,
          render: renderCollaborationCaret,
          selectionRender: renderCollaborationSelection,
          user: collaborationUser,
        }),
        DocumentHorizontalRule,
        DocumentImage,
        Highlight.configure({ multicolor: true }),
        DocumentBlockBackground.configure({
          allowedColors: documentColors.map((color) => color.value),
        }),
        TextStyle,
        Color,
        TextAlign.configure({
          alignments: ["left", "center", "right"],
          types: ["heading", "paragraph"],
        }),
        TaskList,
        DocumentTaskItem,
        PreserveTableCellTypeOnPaste,
        TableKit.configure({ table: { resizable: true } }),
        DocumentDecorations,
        Placeholder.configure({
          placeholder: "开始撰写文档…",
        }),
      ],
      shouldRerenderOnTransaction: true,
    },
    [
      collaborationDocument,
      collaborationProvider,
      collaborationUser,
      DocumentDecorations,
      PreserveTableCellTypeOnPaste,
    ]
  )

  const imageResolutions = useDocumentImageResolutions(editor)
  const [editorContainer, setEditorContainer] =
    React.useState<HTMLDivElement | null>(null)

  if (!editor) return null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DocumentToolbar editor={editor} />
      <div className="document-workspace-canvas min-h-0 flex-1 overflow-y-auto p-4">
        <div
          className="document-editor mx-auto min-h-full max-w-4xl border bg-background px-8 py-12 shadow-md sm:px-14 sm:py-16"
          ref={setEditorContainer}
        >
          <input
            aria-label="文档页面标题"
            className="mb-8 w-full border-b bg-transparent pb-5 text-4xl font-semibold tracking-tight outline-none placeholder:text-muted-foreground/60"
            onBlur={onTitleBlur}
            onChange={(event) => onTitleChange(event.target.value)}
            placeholder="无标题文档"
            value={title}
          />
          <DocumentImageResolutionContext.Provider value={imageResolutions}>
            <EditorContent editor={editor} />
          </DocumentImageResolutionContext.Provider>
          <DocumentBlockHandle editor={editor} />
          <DocumentTableMenu container={editorContainer} editor={editor} />
        </div>
      </div>
    </div>
  )
}

function renderCollaborationCaret(user: Record<string, unknown>) {
  const color = safePresenceColor(user.color)
  const cursor = document.createElement("span")
  cursor.className = "collaboration-carets__caret"
  cursor.style.borderColor = color

  const label = document.createElement("span")
  label.className = "collaboration-carets__label"
  label.style.backgroundColor = color
  label.textContent = typeof user.name === "string" ? user.name : "协作者"
  cursor.append(label)
  return cursor
}

function renderCollaborationSelection(user: Record<string, unknown>) {
  const color = safePresenceColor(user.color)
  return {
    class: "collaboration-carets__selection",
    nodeName: "span",
    style: `background-color: ${color}38`,
  }
}
