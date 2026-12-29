import GridViewIcon from "@hugeicons/core-free-icons/dist/esm/GridViewIcon"
import MessageMultiple02Icon from "@hugeicons/core-free-icons/dist/esm/MessageMultiple02Icon"
import UserIcon from "@hugeicons/core-free-icons/dist/esm/UserIcon"
import { createURL } from "expo-linking"
import { useState } from "react"
import { View } from "react-native"
import { AppIcon } from "@/components/icons/app-icon"
import {
  XGUIButton, XGUIFooter, XGUIList, XGUIListCountFooter, XGUIListItem, XGUITabbar, XGUITabbarItem, useXGUIToast,
} from "@/xgui"
import { Example, Note, Row } from "./examples"

export function ListDemo() {
  const [sort, setSort] = useState("按时间")
  const toast = useXGUIToast()
  return (
    <>
      <XGUIList title="普通列表">
        <XGUIListItem title="消息" description="轻点或长按试试" value="3 条未读"
          icon={props => <AppIcon {...props} icon={MessageMultiple02Icon} />}
          onPress={() => toast.show({ message: "单击了消息" })}
          onLongPress={() => toast.show({ message: "长按了消息" })} />
        <XGUIListItem separator title="排序方式" value={sort} />
      </XGUIList>
      <View style={{ paddingHorizontal: 16 }}>
        <XGUIList title="单选列表" variant="form-radio">
          {["按时间", "按名称"].map((title, index) => (
            <XGUIListItem key={title} title={title} radio separator={index > 0} onPress={() => setSort(title)}
              value={sort === title ? "已选中" : undefined} accessibilityLabel={title + (sort === title ? "，已选中" : "")} />
          ))}
        </XGUIList>
      </View>
      <XGUIList title="大尺寸操作项" size="large">
        <XGUIListItem title="切换排序" centerContent link onPress={() => setSort(sort === "按名称" ? "按时间" : "按名称")} />
        <XGUIListItem title="重置为按时间排序" centerContent destructive separator onPress={() => setSort("按时间")} />
      </XGUIList>
    </>
  )
}

export function CountDemo() {
  const [count, setCount] = useState(2)
  return (
    <>
      <Example title="调整列表长度">
        <Row>
          <XGUIButton size="mini" disabled={count >= 8} onPress={() => setCount(count + 1)}>增加一项</XGUIButton>
          <XGUIButton size="mini" disabled={!count} variant="secondary" onPress={() => setCount(count - 1)}>移除一项</XGUIButton>
        </Row>
      </Example>
      <XGUIList>
        {Array.from({ length: count }, (_, i) => <XGUIListItem key={i} title={"示例项目 " + (i + 1)} separator={i > 0} />)}
        <XGUIListCountFooter count={count} noun="项目" />
      </XGUIList>
    </>
  )
}

export function FooterDemo() {
  return (
    <>
      <Example title="纯文本"><XGUIFooter text="即应 · 组件示例" /></Example>
      <Example title="应用内链接">
        <XGUIFooter text="更多调试工具" links={[
          { label: "主题配色", url: createURL("/debug/theme-colors") },
          { label: "Markdown 排版", url: createURL("/debug/markdown-layout") },
        ]} />
      </Example>
    </>
  )
}

const tabs = [
  { label: "消息", icon: MessageMultiple02Icon },
  { label: "工作台", icon: GridViewIcon },
  { label: "我的", icon: UserIcon },
]

export function TabbarDemo() {
  const [selected, setSelected] = useState("工作台")
  const [unread, setUnread] = useState(8)
  return (
    <>
      <Example title="切换标签">
        <Note>当前标签：{selected}。点按「消息」清除未读数。</Note>
        <XGUIButton variant="secondary" onPress={() => setUnread(120)}>模拟 120 条未读</XGUIButton>
      </Example>
      <View style={{ flexGrow: 1 }} />
      <XGUITabbar>
        {tabs.map(({ label, icon }) => (
          <XGUITabbarItem key={label} label={label} icon={icon} active={selected === label}
            unreadCount={label === "消息" ? unread : 0} onPress={() => {
              setSelected(label)
              if (label === "消息") setUnread(0)
            }} />
        ))}
      </XGUITabbar>
    </>
  )
}
