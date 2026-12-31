import {
  ArrowUpRight,
  FileText,
  Table2,
  Presentation,
  FileCode2,
  FileType2,
  Workflow,
  Video,
  Phone,
} from "@/components/icons"
import type { ResourceCardPresentation } from "../../../shared/resource-card"

const icons = {
  document: FileText,
  table: Table2,
  slides: Presentation,
  markdown: FileCode2,
  pdf: FileType2,
  diagram: Workflow,
  video: Video,
  phone: Phone,
}
const tones = {
  blue: "bg-xgui-blue/10 text-xgui-blue",
  green: "bg-xgui-brand/10 text-xgui-brand",
  orange: "bg-xgui-orange/10 text-xgui-orange",
  purple: "bg-xgui-purple/10 text-xgui-purple",
  destructive: "bg-destructive/10 text-destructive",
  indigo: "bg-xgui-indigo/10 text-xgui-indigo",
  neutral: "bg-foreground/6 text-muted-foreground",
}
export function ResourceCardContent({
  title,
  presentation,
}: {
  title: string
  presentation: ResourceCardPresentation
}) {
  const Icon = icons[presentation.icon]
  return (
    <span
      className="grid w-72 max-w-full gap-3 rounded-xl border border-border bg-card p-3 text-left shadow-sm"
      data-resource-card={presentation.icon}
    >
      <span className="flex min-w-0 items-start gap-3">
        <span
          className={`flex size-12 shrink-0 items-center justify-center rounded-xl ${tones[presentation.tone]}`}
        >
          <Icon className="size-6" strokeWidth={1.6} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 pt-0.5">
          <span className="line-clamp-2 text-sm leading-5 font-semibold break-words text-foreground">
            {title}
          </span>
          <span className="mt-1 block text-xs leading-4 text-muted-foreground">
            {presentation.label !== title
              ? presentation.label
              : presentation.detail}
          </span>
        </span>
      </span>
      {presentation.detail && presentation.label !== title && (
        <span className="line-clamp-2 text-xs leading-5 break-words text-muted-foreground">
          {presentation.detail}
        </span>
      )}
      <span className="flex items-center justify-between gap-3 border-t border-foreground/8 pt-2.5 text-xs">
        <span className="rounded bg-foreground/5 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-muted-foreground">
          {presentation.badge}
        </span>
        {presentation.action && (
          <span className="flex items-center gap-1 text-muted-foreground">
            {presentation.action}
            <ArrowUpRight className="size-3.5" strokeWidth={1.6} aria-hidden />
          </span>
        )}
      </span>
    </span>
  )
}
