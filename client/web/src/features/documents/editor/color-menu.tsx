import { type Editor } from "@tiptap/react"
import { TextColor, Paintbrush } from "@/components/icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { documentColors } from "./colors"

type DocumentColorPaletteProps = {
  label: string
  onColorSelect: (color: string | null) => void
  resetLabel: string
  resetSwatchClassName: string
}

function DocumentColorPalette(props: DocumentColorPaletteProps) {
  return (
    <DropdownMenuContent align="center" className="w-auto">
      <DocumentColorPaletteItems {...props} />
    </DropdownMenuContent>
  )
}

export function DocumentColorPaletteItems({
  label,
  onColorSelect,
  resetLabel,
  resetSwatchClassName,
}: DocumentColorPaletteProps) {
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-1">
        <DropdownMenuLabel className="px-1">{label}</DropdownMenuLabel>
        <DropdownMenuItem
          className="h-7 px-2"
          onSelect={() => onColorSelect(null)}
        >
          <span
            className={cn("size-4 rounded-full border", resetSwatchClassName)}
          />
          {resetLabel}
        </DropdownMenuItem>
      </div>
      <DropdownMenuSeparator />
      <div className="grid grid-cols-10 gap-0.5 p-1">
        {documentColors.map((color) => (
          <DropdownMenuItem
            aria-label={color.label}
            className="size-6 justify-center rounded-full p-0"
            key={color.label}
            onSelect={() => onColorSelect(color.value)}
            title={color.label}
          >
            <span
              className="size-4 rounded-full border border-black/10"
              style={{ backgroundColor: color.value }}
            />
          </DropdownMenuItem>
        ))}
      </div>
    </>
  )
}

export function TextColorMenu({ editor }: { editor: Editor }) {
  function setTextColor(color: string | null) {
    if (color) editor.chain().focus().setColor(color).run()
    else editor.chain().focus().unsetColor().run()
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label="字体颜色"
          size="icon-sm"
          title="字体颜色"
          type="button"
          variant="ghost"
        >
          <TextColor />
        </Button>
      </DropdownMenuTrigger>
      <DocumentColorPalette
        label="字体颜色"
        onColorSelect={setTextColor}
        resetLabel="默认颜色"
        resetSwatchClassName="bg-foreground"
      />
    </DropdownMenu>
  )
}

export function TextHighlightMenu({ editor }: { editor: Editor }) {
  function setTextHighlight(color: string | null) {
    if (color) editor.chain().focus().setHighlight({ color }).run()
    else editor.chain().focus().unsetHighlight().run()
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label="文字背景色"
          size="icon-sm"
          title="文字背景色"
          type="button"
          variant="ghost"
        >
          <Paintbrush />
        </Button>
      </DropdownMenuTrigger>
      <DocumentColorPalette
        label="文字背景色"
        onColorSelect={setTextHighlight}
        resetLabel="无背景色"
        resetSwatchClassName="bg-background"
      />
    </DropdownMenu>
  )
}
