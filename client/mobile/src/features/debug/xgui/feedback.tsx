import { useState } from "react"
import {
  XGUIBadge, XGUIButton, XGUIInformationBar, XGUIList, XGUIListItem, XGUILoadingIcon, XGUILoadmore,
  XGUIProgress, XGUISwitch, useXGUITheme, useXGUIToast,
} from "@/xgui"
import { Example, Note, Row } from "./examples"

export function BadgeDemo() {
  const { colors } = useXGUITheme()
  const [count, setCount] = useState(98)
  return (
    <>
      <XGUIList title="数字、圆点与自定义颜色">
        <XGUIListItem title="消息" trailing={<XGUIBadge count={8} />} />
        <XGUIListItem separator title="新动态" trailing={<XGUIBadge dot count={1} />} />
        <XGUIListItem separator title="待办" trailing={<XGUIBadge count={12} size="large" backgroundColor={colors.indigo} />} />
      </XGUIList>
      <Example title="超过 99 显示 99+，归零隐藏">
        <Row><Note>未读 {count} 条</Note><XGUIBadge count={count} /></Row>
        <Row>
          <XGUIButton size="mini" onPress={() => setCount(count + 1)}>增加一条</XGUIButton>
          <XGUIButton size="mini" variant="secondary" onPress={() => setCount(count ? 0 : 98)}>{count ? "清零" : "重置"}</XGUIButton>
        </Row>
      </Example>
    </>
  )
}

export function InformationDemo() {
  const [visible, setVisible] = useState(true)
  const [retried, setRetried] = useState(false)
  return (
    <>
      <Example title="提示与警告样式">
        <XGUIInformationBar floating={false} variant="tips-strong" message="强提示 · 有新版本可用" />
        <XGUIInformationBar floating={false} variant="tips-weak" message="弱提示 · 已切换为只读模式" />
        <XGUIInformationBar floating={false} variant="warn-strong" message="强警告 · 存储空间不足" />
        <XGUIInformationBar floating={false} variant="warn-weak" message="弱警告 · 文件即将过期" />
        <XGUIInformationBar floating={false} variant="warn-no-color" showIcon={false} message="无底色警告 · 暂无网络连接" />
      </Example>
      <Example title="可操作的提示条">
        {visible && <XGUIInformationBar floating={false} variant={retried ? "tips-weak" : "warn-weak"}
          message={retried ? "示例已恢复" : "加载失败"} onClose={() => setVisible(false)}
          actionLabel={retried ? undefined : "重试"} onActionPress={() => setRetried(true)} />}
        <XGUIButton variant="secondary" onPress={() => { setVisible(true); setRetried(false) }}>重置提示</XGUIButton>
      </Example>
    </>
  )
}

const toasts = [
  { type: "text", title: "文字提示", message: "这是一条轻提示" },
  { type: "success", title: "成功提示", message: "操作成功" },
  { type: "error", title: "错误提示", message: "操作失败" },
  { type: "loading", title: "加载提示", message: "加载中" },
] as const

export function ToastDemo() {
  const toast = useXGUIToast()
  const [modal, setModal] = useState(false)
  return (
    <XGUIList title="点按预览，1.5 秒后自动关闭">
      <XGUIListItem title="显示时阻止页面操作" trailing={
        <XGUISwitch accessibilityLabel="阻止页面操作" value={modal} onValueChange={setModal} />
      } />
      {toasts.map(({ type, title, message }) => (
        <XGUIListItem key={type} title={title} separator onPress={() => toast.show({ type, message, modal, duration: 1500 })} />
      ))}
    </XGUIList>
  )
}

export function LoadingDemo() {
  const { colors } = useXGUITheme()
  const [brand, setBrand] = useState(true)
  return (
    <Example title="尺寸与颜色">
      <Row>
        {[16, 24, 36].map(size => (
          <Row key={size}><XGUILoadingIcon size={size} color={brand ? colors.brand : colors.textSecondary} /><Note>{size}</Note></Row>
        ))}
      </Row>
      <XGUIButton variant="secondary" onPress={() => setBrand(!brand)}>{brand ? "切换为灰色" : "切换为品牌色"}</XGUIButton>
    </Example>
  )
}

export function LoadmoreDemo() {
  const [loading, setLoading] = useState(true)
  return (
    <>
      <Example title="加载状态">
        {loading ? <XGUILoadmore /> : <XGUILoadmore variant="line">没有更多了</XGUILoadmore>}
        <XGUIButton variant="secondary" onPress={() => setLoading(!loading)}>{loading ? "结束加载" : "重新加载"}</XGUIButton>
      </Example>
      <Example title="分隔线与圆点">
        <XGUILoadmore variant="line">昨天</XGUILoadmore>
        <XGUILoadmore variant="dot" accessibilityLabel="列表末尾" />
      </Example>
    </>
  )
}

export function ProgressDemo() {
  const [value, setValue] = useState(40)
  return (
    <>
      <Example title="进度与操作">
        <XGUIProgress value={value} accessibilityLabel="示例进度" operation={<Note>{value}%</Note>} />
        <Row>
          <XGUIButton size="mini" disabled={value === 100} onPress={() => setValue(value + 10)}>增加 10%</XGUIButton>
          <XGUIButton size="mini" variant="secondary" onPress={() => setValue(0)}>重置</XGUIButton>
        </Row>
      </Example>
      <Example title="已完成"><XGUIProgress value={100} /></Example>
    </>
  )
}
