import StudentCardIcon from "@hugeicons/core-free-icons/dist/esm/StudentCardIcon"
import Svg, { Path } from "react-native-svg"
import { XGUIListItem, useXGUITheme } from "@/xgui"

export function NamecardItem({ onPress, disabled }: { onPress: () => void; disabled?: boolean }) {
  const { colors } = useXGUITheme()
  return (
    <XGUIListItem
      accessibilityLabel="分享名片"
      centerContent
      leading={
        <Svg width={26} height={26} viewBox="0 0 24 24" fill="none" accessible={false}>
          {StudentCardIcon.map(([, attributes]) => (
            <Path
              key={attributes.key}
              d={attributes.d}
              stroke={colors.link}
              strokeWidth={1}
              strokeLinecap={attributes.strokeLinecap}
              strokeLinejoin={attributes.strokeLinejoin}
            />
          ))}
        </Svg>
      }
      link
      minHeight={60}
      disabled={disabled}
      onPress={onPress}
      title="分享名片"
      titleFontSize={16}
    />
  )
}
