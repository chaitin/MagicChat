import * as Clipboard from "expo-clipboard"
import { formatContactPhone } from "@/domain/contacts/contact-display"
import type { EntityProfile } from "@/domain/entities/entity-profile"
import { XGUIList, XGUIListItem, useXGUIToast } from "@/xgui"

type ProfileField = {
  label: string
  value: string
}

export function EntityDetailFields({ profile }: { profile: EntityProfile }) {
  const toast = useXGUIToast()
  const fields = buildProfileFields(profile)

  async function copyValue(value: string) {
    const copied = await Clipboard.setStringAsync(value).catch(() => false)
    toast.show({
      message: copied ? "已复制" : "复制失败",
      type: copied ? "text" : "error",
      modal: false,
      duration: 1_000,
    })
  }

  return (
    <XGUIList>
      {fields.map((field, index) => {
        const value = field.value.trim()
        const canCopy = profile.type === "user" && value.length > 0
        return (
          <XGUIListItem
            key={field.label}
            accessibilityLabel={canCopy ? `复制${field.label}` : undefined}
            minHeight={60}
            onPress={canCopy ? () => void copyValue(value) : undefined}
            separator={index > 0}
            title={field.label}
            titleFontSize={16}
            value={value || "未设置"}
          />
        )
      })}
    </XGUIList>
  )
}

function buildProfileFields(profile: EntityProfile): ProfileField[] {
  if (profile.type === "user") {
    return [
      { label: "姓名", value: profile.name },
      { label: "昵称", value: profile.nickname },
      { label: "邮箱", value: profile.email },
      { label: "手机", value: formatContactPhone(profile.phone) },
    ]
  }

  if (profile.type === "app") {
    return [
      { label: "类型", value: "应用" },
      ...(profile.developerName
        ? [{ label: "开发者", value: profile.developerName }]
        : []),
    ]
  }

  return [
    { label: "类型", value: "群聊" },
    { label: "成员", value: `${profile.memberCount} 人群聊` },
    { label: "状态", value: profile.joined ? "已加入" : "未加入" },
  ]
}
