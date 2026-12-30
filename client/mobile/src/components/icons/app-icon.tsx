import Svg, { Circle, Path } from "react-native-svg"
import { iconStroke } from "./icon-metrics"

export type IconData = readonly (readonly ["path" | "circle", {
  key: string
  d?: string
  cx?: string
  cy?: string
  r?: string
  fill?: string
  stroke?: string
  strokeLinecap?: "round"
  strokeLinejoin?: "round"
}])[]

type AppIconProps = {
  icon: IconData
  color: string
  size: number
  strokeWidth?: number
  opacity?: number
  fill?: string
  accessibilityLabel?: string
}

// 单色图标先用实色绘制，再统一设置透明度，避免重叠的路径重复混色。
function resolveIconPaint(paint: Pick<AppIconProps, "color" | "fill" | "opacity">) {
  const { color, fill, opacity } = paint
  if (fill != null && fill !== "none" && fill !== color) return paint

  const rgba = /^rgba\(\s*(\d+\s*,\s*\d+\s*,\s*\d+)\s*,\s*(\d*\.?\d+)\s*\)$/i.exec(color)
  if (!rgba) return paint
  const alpha = Number(rgba[2])
  if (alpha >= 1) return paint

  const rgb = "rgb(" + rgba[1] + ")"
  return { color: rgb, fill: fill === color ? rgb : fill, opacity: (opacity ?? 1) * alpha }
}

// 调用方按需导入单个 Hugeicons 模块，避免把整套图标打进移动端。
export function AppIcon(props: AppIconProps) {
  const { icon, size, strokeWidth = iconStroke.normal, accessibilityLabel } = props
  const { color, fill, opacity } = resolveIconPaint(props)
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      opacity={opacity}
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
    >
      {icon.map(([tag, attributes]) => {
        const paint = {
          fill: attributes.fill === "currentColor" ? color : (fill ?? "none"),
          stroke: attributes.stroke === "currentColor" ? color : "none",
          strokeWidth,
          strokeLinecap: attributes.strokeLinecap,
          strokeLinejoin: attributes.strokeLinejoin,
        }
        return tag === "circle" ? (
          <Circle key={attributes.key} cx={attributes.cx} cy={attributes.cy} r={attributes.r} {...paint} />
        ) : (
          <Path key={attributes.key} d={attributes.d} {...paint} />
        )
      })}
    </Svg>
  )
}
