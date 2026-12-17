import { Extension } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { CellSelection } from "@tiptap/pm/tables"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

const activeTableCellPluginKey = new PluginKey("activeTableCell")
export const activeBlockPluginKey = new PluginKey<number | null>("activeBlock")

export const DocumentDecorations = Extension.create({
  name: "documentDecorations",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: activeTableCellPluginKey,
        props: {
          decorations(state) {
            const selection = state.selection
            if (selection instanceof CellSelection) {
              return DecorationSet.empty
            }
            const $anchor = selection.$anchor
            for (let depth = $anchor.depth; depth > 0; depth -= 1) {
              const node = $anchor.node(depth)
              if (
                node.type.name !== "tableCell" &&
                node.type.name !== "tableHeader"
              ) {
                continue
              }
              const from = $anchor.before(depth)
              return DecorationSet.create(state.doc, [
                Decoration.node(from, from + node.nodeSize, {
                  class: "document-table-active-cell",
                }),
              ])
            }
            return DecorationSet.empty
          },
        },
      }),
      new Plugin<number | null>({
        key: activeBlockPluginKey,
        state: {
          init: () => null,
          apply(transaction, activeBlockPos) {
            const nextActiveBlockPos = transaction.getMeta(
              activeBlockPluginKey
            ) as number | null | undefined
            if (nextActiveBlockPos !== undefined) return nextActiveBlockPos
            if (activeBlockPos === null) return null

            const mapped = transaction.mapping.mapResult(activeBlockPos)
            return mapped.deleted ? null : mapped.pos
          },
        },
        props: {
          decorations(state) {
            const pos = activeBlockPluginKey.getState(state)
            if (pos === null || pos === undefined) return DecorationSet.empty
            const node = state.doc.nodeAt(pos)
            if (!node) return DecorationSet.empty
            return DecorationSet.create(state.doc, [
              Decoration.node(pos, pos + node.nodeSize, {
                class: "document-block-active",
              }),
            ])
          },
        },
      }),
    ]
  },
})
