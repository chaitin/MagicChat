import { useState } from "react"
import { View } from "react-native"
import {
  XGUIButton, XGUIFilledSearchBar, XGUIInput, XGUIList, XGUIListItem, XGUIPicker, XGUISwitch,
  useXGUITheme, useXGUIToast, type XGUIPickerColumn,
} from "@/xgui"
import { Example, Note, Row } from "./examples"

export function ButtonDemo() {
  const toast = useXGUIToast()
  const press = (label: string) => () => toast.show({ message: "点击了" + label, modal: false })
  return (
    <>
      <Example title="按钮类型">
        <XGUIButton onPress={press("主要按钮")}>主要按钮</XGUIButton>
        <XGUIButton variant="secondary" onPress={press("次要按钮")}>次要按钮</XGUIButton>
        <XGUIButton variant="danger" onPress={press("危险按钮")}>危险按钮</XGUIButton>
      </Example>
      <Example title="按钮状态">
        <XGUIButton disabled>不可用</XGUIButton>
        <XGUIButton loading>加载中</XGUIButton>
      </Example>
      <Example title="按钮尺寸">
        <XGUIButton onPress={press("默认按钮")}>默认按钮</XGUIButton>
        <Row>
          <XGUIButton size="mini" onPress={press("小型按钮")}>小型按钮</XGUIButton>
          <XGUIButton size="xmini" onPress={press("超小按钮")}>超小按钮</XGUIButton>
        </Row>
      </Example>
    </>
  )
}

export function InputDemo() {
  const { colors } = useXGUITheme()
  const [name, setName] = useState("小满")
  const [draft, setDraft] = useState("")
  return (
    <>
      <XGUIList title="表单输入">
        <XGUIInput label="昵称" placeholder="输入昵称" value={name} onChangeText={setName} clearable separator />
        <XGUIInput label="编号" value="XGUI-001" disabled />
      </XGUIList>
      <Example title="多行输入">
        <View style={{ height: 96, backgroundColor: colors.background0, padding: 10, borderRadius: 8 }}>
          <XGUIInput variant="composer" multiline maxLength={100} style={{ textAlignVertical: "top" }}
            value={draft} onChangeText={setDraft} placeholder="试着输入几行文字" accessibilityLabel="多行文字" />
        </View>
        <Note>{draft.length} / 100</Note>
      </Example>
    </>
  )
}

const samples = ["春日来信", "夏夜星空", "秋日午后", "冬日暖阳"]

export function SearchDemo() {
  const [query, setQuery] = useState<string | null>(null)
  const results = samples.filter(name => name.includes(query?.trim() ?? ""))
  return (
    <>
      {query === null ? (
        <XGUIFilledSearchBar placeholder="搜索示例标题" onPress={() => setQuery("")} />
      ) : (
        <XGUIFilledSearchBar autoFocus placeholder="搜索示例标题" value={query} onChangeText={setQuery} onCancel={() => setQuery(null)} />
      )}
      <XGUIList title={query ? "搜索结果" : "示例标题"}>
        {results.map((name, index) => <XGUIListItem key={name} title={name} separator={index > 0} />)}
        {!results.length && <XGUIListItem title="没有匹配的标题" centerContent />}
      </XGUIList>
    </>
  )
}

export function SwitchDemo() {
  const [active, setActive] = useState(true)
  return (
    <XGUIList title="切换开关，对比下方禁用样式">
      <XGUIListItem title={active ? "已开启" : "已关闭"} trailing={
        <XGUISwitch accessibilityLabel="切换示例" value={active} onValueChange={setActive} />
      } />
      <XGUIListItem title="禁用时淡化" separator trailing={
        <XGUISwitch accessibilityLabel="禁用时淡化" disabled dimWhenDisabled value={active} onValueChange={setActive} />
      } />
      <XGUIListItem title="禁用时保持原色" separator trailing={
        <XGUISwitch accessibilityLabel="禁用时保持原色" disabled dimWhenDisabled={false} value={active} onValueChange={setActive} />
      } />
    </XGUIList>
  )
}

const drinks = ["绿茶", "红茶", "乌龙茶", "花茶"].map(label => ({ label, value: label, disabled: label === "红茶" }))
const temperature = ["常温", "少冰", "热饮"].map(label => ({ label, value: label }))

function PickerRow({ title, columns, separator }: { title: string; columns: XGUIPickerColumn<string>[]; separator?: boolean }) {
  const [value, setValue] = useState<readonly string[]>(() => columns.map(column => column[0].value))
  const [draft, setDraft] = useState(value)
  const [open, setOpen] = useState(false)
  return (
    <>
      <XGUIListItem title={title} value={value.join(" · ")} separator={separator} onPress={() => { setDraft(value); setOpen(true) }} />
      <XGUIPicker title={title} open={open} onOpenChange={setOpen} columns={columns} value={draft} onChange={setDraft} onConfirm={setValue} />
    </>
  )
}

export function PickerDemo() {
  return (
    <XGUIList title="点按选择，灰色选项不可用">
      <PickerRow title="单列选择" columns={[drinks]} />
      <PickerRow title="双列选择" columns={[drinks, temperature]} separator />
    </XGUIList>
  )
}
