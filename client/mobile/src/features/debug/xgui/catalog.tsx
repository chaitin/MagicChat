import ArrowRight01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowRight01Icon"
import { Redirect, useLocalSearchParams, useRouter, type Href } from "expo-router"
import type { ReactNode } from "react"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { AppHeader } from "@/components/navigation/app-header"
import { XGUIList, XGUIListItem, useXGUITheme } from "@/xgui"
import { ButtonDemo, InputDemo, PickerDemo, SearchDemo, SwitchDemo } from "./controls"
import { BadgeDemo, InformationDemo, LoadingDemo, LoadmoreDemo, ProgressDemo, ToastDemo } from "./feedback"
import { CountDemo, FooterDemo, ListDemo, TabbarDemo } from "./lists"
import { GalleryDemo, PreviewBarDemo } from "./media"
import { ActionSheetDemo, DialogDemo, HalfScreenDemo, PopoverDemo } from "./overlays"

const groups = [
  { title: "基础交互", items: [
    { id: "button", title: "按钮", name: "Button", Demo: ButtonDemo },
    { id: "input", title: "输入框", name: "Input", Demo: InputDemo },
    { id: "search-bar", title: "搜索框", name: "FilledSearchBar", Demo: SearchDemo },
    { id: "switch", title: "开关", name: "Switch", Demo: SwitchDemo },
    { id: "picker", title: "选择器", name: "Picker", Demo: PickerDemo },
  ] },
  { title: "列表与导航", items: [
    { id: "list", title: "列表", name: "List", Demo: ListDemo },
    { id: "list-count-footer", title: "列表统计页脚", name: "ListCountFooter", Demo: CountDemo },
    { id: "footer", title: "页脚", name: "Footer", Demo: FooterDemo },
    { id: "tabbar", title: "底部导航栏", name: "Tabbar", Demo: TabbarDemo },
  ] },
  { title: "弹窗与菜单", items: [
    { id: "dialog", title: "对话框", name: "Dialog", Demo: DialogDemo },
    { id: "half-screen-dialog", title: "半屏弹窗", name: "HalfScreenDialog", Demo: HalfScreenDemo },
    { id: "action-sheet", title: "操作面板", name: "ActionSheet", Demo: ActionSheetDemo },
    { id: "popover-menu", title: "浮动菜单", name: "PopoverMenu", Demo: PopoverDemo },
  ] },
  { title: "状态与反馈", items: [
    { id: "badge", title: "徽标", name: "Badge", Demo: BadgeDemo },
    { id: "information-bar", title: "信息提示条", name: "InformationBar", Demo: InformationDemo },
    { id: "toast", title: "轻提示", name: "Toast", Demo: ToastDemo },
    { id: "loading-icon", title: "加载图标", name: "LoadingIcon", Demo: LoadingDemo },
    { id: "loadmore", title: "加载更多", name: "Loadmore", Demo: LoadmoreDemo },
    { id: "progress", title: "进度条", name: "Progress", Demo: ProgressDemo },
  ] },
  { title: "媒体预览", items: [
    { id: "gallery", title: "图片预览", name: "Gallery", Demo: GalleryDemo },
    { id: "preview-bar", title: "预览工具栏", name: "PreviewBar", Demo: PreviewBarDemo },
  ] },
]

function Page({ title, backTo, children, hasTabbar = false }: {
  title: string
  backTo: string
  children: ReactNode
  hasTabbar?: boolean
}) {
  const router = useRouter()
  return (
    <>
      <AppHeader title={title} onBackPress={() => router.canGoBack() ? router.back() : router.replace(backTo as Href)} />
      <KeyboardAwareScreen
        edges={hasTabbar ? ["left", "right"] : ["left", "right", "bottom"]}
        contentStyle={{ paddingBottom: hasTabbar ? 0 : 16, gap: 12 }}
      >
        {children}
      </KeyboardAwareScreen>
    </>
  )
}

export function ComponentDirectory() {
  const router = useRouter()
  const { colors } = useXGUITheme()
  return (
    <Page title="XGUI 组件" backTo="/debug">
      {groups.map(group => (
        <XGUIList title={group.title} key={group.title}>
          {group.items.map(({ id, title, name }, index) => (
            <XGUIListItem
              key={id} title={title} value={name} separator={index > 0}
              accessibilityLabel={title + "，" + name}
              trailing={<AppIcon icon={ArrowRight01Icon} color={colors.textPlaceholder} size={iconSizes.chevron} />}
              onPress={() => router.push(("/debug/xgui/" + id) as Href)}
            />
          ))}
        </XGUIList>
      ))}
    </Page>
  )
}

export function ComponentExample() {
  const { component } = useLocalSearchParams<{ component: string }>()
  const item = groups.flatMap(group => group.items).find(entry => entry.id === component)
  if (!item) return <Redirect href={"/debug/xgui" as Href} />
  const { title, Demo } = item
  return (
    <Page title={title} backTo="/debug/xgui" hasTabbar={Demo === TabbarDemo}>
      <Demo />
    </Page>
  )
}
