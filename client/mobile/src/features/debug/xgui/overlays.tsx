import { useRef, useState } from "react"
import { ScrollView, View } from "react-native"
import {
  XGUIActionSheet, XGUIButton, XGUIDialog, XGUIHalfScreenDialog, XGUIList, XGUIListItem, XGUIPopoverMenu,
  XGUIProgress, type XGUIPopoverPlacement,
} from "@/xgui"
import { Example, Note, Row } from "./examples"

const dialogs = ["提示对话框", "确认对话框", "危险操作对话框", "自定义内容对话框"]

export function DialogDemo() {
  const [dialog, setDialog] = useState("")
  const [result, setResult] = useState("点按上方任一项打开对话框。")
  const prompt = dialog === "提示对话框"
  const danger = dialog === "危险操作对话框"
  const custom = dialog === "自定义内容对话框"
  function finish(message: string) {
    setDialog("")
    setResult(message)
  }
  return (
    <>
      <XGUIList>
        {dialogs.map((title, index) => (
          <XGUIListItem key={title} title={title} separator={index > 0} onPress={() => setDialog(title)} />
        ))}
      </XGUIList>
      <Example title="操作结果"><Note>{result}</Note></Example>
      <XGUIDialog open={!!dialog} dismissible onOpenChange={open => { if (!open) finish("已关闭") }}
        title={danger ? "删除示例草稿？" : custom ? "下载进度" : prompt ? "提示" : "保存示例草稿？"}
        description={custom ? undefined : "此操作仅用于演示，不影响真实草稿。"}
        actions={prompt || custom ? [{ label: "知道了", onPress: () => finish("已读提示") }] : [
          { label: "取消", onPress: () => finish("已取消") },
          { label: danger ? "删除" : "保存", variant: danger ? "destructive" : "primary",
            onPress: () => finish(danger ? "已确认删除示例草稿" : "已确认保存示例草稿") },
        ]}>
        {custom && <XGUIProgress value={65} operation={<Note>65%</Note>} />}
      </XGUIDialog>
    </>
  )
}

export function HalfScreenDemo() {
  const [open, setOpen] = useState(false)
  const [side, setSide] = useState<"left" | "right">("right")
  const [choice, setChoice] = useState("未选择")
  const [draft, setDraft] = useState(choice)
  return (
    <Example title="关闭按钮位置">
      <Row>
        {(["left", "right"] as const).map(position => (
          <XGUIButton size="mini" key={position} onPress={() => {
            setDraft(choice)
            setSide(position)
            setOpen(true)
          }}>{position === "left" ? "左侧关闭" : "右侧关闭"}</XGUIButton>
        ))}
      </Row>
      <Note>当前选择：{choice}</Note>
      <XGUIHalfScreenDialog title="选择一个季节" open={open} onOpenChange={setOpen} closeButtonPosition={side}
        footer={<XGUIButton disabled={draft === "未选择"} onPress={() => { setChoice(draft); setOpen(false) }}>确定</XGUIButton>}>
        <ScrollView>
          <XGUIList variant="form-radio">
            {["春天", "夏天", "秋天", "冬天"].map((title, index) => (
              <XGUIListItem key={title} title={title} radio separator={index > 0} onPress={() => setDraft(title)}
                value={draft === title ? "已选中" : undefined} />
            ))}
          </XGUIList>
        </ScrollView>
      </XGUIHalfScreenDialog>
    </Example>
  )
}

export function ActionSheetDemo() {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [result, setResult] = useState("未操作")
  return (
    <Example title="普通、禁用和危险操作">
      <XGUIButton onPress={() => setOpen(true)}>打开操作面板</XGUIButton>
      <Note>示例消息：{pinned ? "已置顶" : "未置顶"} · {result}</Note>
      <XGUIActionSheet open={open} onOpenChange={setOpen} title="示例消息" description="切换置顶时面板保持打开。"
        actions={[
          { label: pinned ? "取消置顶" : "置顶", closeOnPress: false, onPress: () => setPinned(!pinned) },
          { label: "收藏", onPress: () => setResult("已收藏") },
          { label: "转发（不可用）", disabled: true, onPress: () => setResult("已转发") },
          { label: "移除收藏", destructive: true, onPress: () => setResult("已移除收藏") },
        ]} />
    </Example>
  )
}

function Anchor({ label, placement, onSelect }: {
  label: string; placement: XGUIPopoverPlacement; onSelect: (value: string) => void
}) {
  const ref = useRef<View>(null)
  const [open, setOpen] = useState(false)
  return (
    <View collapsable={false} ref={ref}>
      <XGUIButton size="mini" onPress={() => setOpen(true)}>{label}</XGUIButton>
      <XGUIPopoverMenu open={open} onOpenChange={setOpen} anchorRef={ref} placement={placement} items={[
        { label: "标记", onPress: () => onSelect(label + " · 已标记") },
        { label: "取消标记", destructive: true, onPress: () => onSelect(label + " · 已取消标记") },
      ]} />
    </View>
  )
}

export function PopoverDemo() {
  const [result, setResult] = useState("点按四角的按钮，观察菜单位置。")
  return (
    <Example title="锚点与弹出方向">
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Anchor label="左下" placement="bottom-start" onSelect={setResult} />
        <Anchor label="右下" placement="bottom-end" onSelect={setResult} />
      </View>
      <View style={{ minHeight: 160, justifyContent: "center", alignItems: "center" }}><Note>{result}</Note></View>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Anchor label="左上" placement="top-start" onSelect={setResult} />
        <Anchor label="右上" placement="top-end" onSelect={setResult} />
      </View>
    </Example>
  )
}
