import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import type { SVGProps } from "react"

export type IconProps = SVGProps<SVGSVGElement> & { size?: number | string }
export type IconComponent = ReturnType<typeof createIcon>

// 默认将纯装饰图标从读屏树中隐藏，保留状态图标的名称和 SVG 引用。
export function createIcon(icon: IconSvgElement) {
  return function Icon({ strokeWidth = 2, ...props }: IconProps) {
    const labelled =
      props["aria-label"] || props["aria-labelledby"] || props.role
    return (
      <HugeiconsIcon
        aria-hidden={labelled ? undefined : true}
        icon={icon}
        strokeWidth={Number(strokeWidth)}
        {...props}
      />
    )
  }
}
