import { Switch } from "@/components/motion/switch"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"

export function NotificationSettingItem({
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  title: string
  description: string
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <Item variant="outline" size="sm" className="py-2">
      <ItemContent className="min-w-0 gap-0">
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className="text-xs">{description}</ItemDescription>
      </ItemContent>
      <ItemActions className="shrink-0">
        <Switch
          size="sm"
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
          ariaLabel={title}
        />
      </ItemActions>
    </Item>
  )
}
