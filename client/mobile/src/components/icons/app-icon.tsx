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

// 调用方按需导入单个 Hugeicons 模块，避免把整套图标打进移动端。
export function AppIcon({ icon, color, size, strokeWidth = iconStroke.normal, opacity, fill, accessibilityLabel }: AppIconProps) {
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
