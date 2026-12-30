import Attachment01Icon from "@hugeicons/core-free-icons/dist/esm/Attachment01Icon"
import Database01Icon from "@hugeicons/core-free-icons/dist/esm/Database01Icon"
import Delete02Icon from "@hugeicons/core-free-icons/dist/esm/Delete02Icon"
import File01Icon from "@hugeicons/core-free-icons/dist/esm/File01Icon"
import Image01Icon from "@hugeicons/core-free-icons/dist/esm/Image01Icon"
import MessageMultiple02Icon from "@hugeicons/core-free-icons/dist/esm/MessageMultiple02Icon"
import Mic01Icon from "@hugeicons/core-free-icons/dist/esm/Mic01Icon"
import StickerIcon from "@hugeicons/core-free-icons/dist/esm/StickerIcon"
import UserCircleIcon from "@hugeicons/core-free-icons/dist/esm/UserCircleIcon"
import Video01Icon from "@hugeicons/core-free-icons/dist/esm/Video01Icon"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { AppIcon, type IconData } from "@/components/icons/app-icon"
import type { XGUIColors } from "@/xgui/theme/colors"
import { AppHeader } from "@/components/navigation/app-header"
import {
  formatStorageSize,
  type StorageService,
  type StorageAction,
  type StorageUsage,
} from "./storage-model"
import { XGUIActionSheet, XGUIList, XGUIListItem, useXGUITheme, useXGUIToast } from "@/xgui"

type Request<Part extends string> = StorageAction<Part> & { owner: StorageService<Part> }

const categoryIcons: Record<string, [IconData, keyof XGUIColors]> = {
  history: [MessageMultiple02Icon, "brand"],
  image: [Image01Icon, "blue"],
  video: [Video01Icon, "purple"],
  voice: [Mic01Icon, "orange"],
  file: [File01Icon, "blue"],
  other: [Attachment01Icon, "textSecondary"],
  secondary: [UserCircleIcon, "indigo"],
  stickers: [StickerIcon, "brand"],
}

export function StorageManagementView<Part extends string>({
  service,
  onBack,
}: {
  service: StorageService<Part>
  onBack: () => void
}) {
  const { colors } = useXGUITheme()
  const toast = useXGUIToast()
  const [snapshot, setSnapshot] = useState<{ owner: StorageService<Part>; data: StorageUsage<Part> } | null>(
    null,
  )
  const [request, setRequest] = useState<Request<Part> | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [failed, setFailed] = useState(false)
  const [scope, setScope] = useState(service)
  if (scope !== service) {
    setScope(service)
    setRequest(null)
    setSnapshot(null)
    setBusy(false)
    setFailed(false)
    setRefreshing(false)
  }
  const owner = useRef<StorageService<Part> | null>(null)
  const reading = useRef<AbortController | null>(null)
  const clearing = useRef(false)
  const stats = snapshot?.owner === service ? snapshot.data : null
  const pending = request?.owner === service ? request : null

  const refresh = useCallback(() => {
    reading.current?.abort()
    const task = new AbortController()
    reading.current = task
    return service
      .readUsage(task.signal)
      .then(
        (data) => {
          if (task.signal.aborted || owner.current !== service) return
          setSnapshot({ owner: service, data })
          setFailed(false)
          return data
        },
        () => {
          if (!task.signal.aborted && owner.current === service) setFailed(true)
        },
      )
      .finally(() => {
        if (reading.current === task) {
          reading.current = null
          if (owner.current === service) setRefreshing(false)
        }
      })
  }, [service])

  useLayoutEffect(() => {
    owner.current = service
    return () => {
      owner.current = null
      reading.current?.abort()
      clearing.current = false
    }
  }, [service])
  useEffect(() => {
    void refresh()
  }, [refresh])

  function confirm(action: StorageAction<Part>) {
    if (owner.current === service && !clearing.current) setRequest({ ...action, owner: service })
  }

  async function clear(action: Request<Part>) {
    // 确认框退场后才触发。换账号、离开页面或重复点击时不执行旧请求。
    if (owner.current !== action.owner || clearing.current) return
    clearing.current = true
    reading.current?.abort()
    setBusy(true)
    try {
      const result = await action.owner.clear(action.parts)
      if (owner.current !== action.owner) return
      const updated = await refresh()
      if (owner.current !== action.owner) return
      if (result.failed.length) {
        const message =
          result.failed.length === action.parts.length
            ? "清理失败，请稍后重试"
            : "部分内容清理失败，请下拉刷新后核对"
        toast.show({ message, modal: false, type: "error" })
      } else if (result.skipped) {
        toast.show({
          message: "已跳过 " + result.skipped + " 个在用或受保护的文件",
          modal: false,
          type: "text",
        })
      } else {
        const remaining = action.parts.length > 1 && updated?.cacheBytes
        const message = remaining ? "清理完成，剩余缓存 " + formatStorageSize(remaining) : "清理完成"
        toast.show({ message, modal: false, type: "success" })
      }
    } catch {
      if (owner.current === action.owner)
        toast.show({ message: action.label + "清理失败，请稍后重试", modal: false, type: "error" })
    } finally {
      if (owner.current === action.owner) {
        clearing.current = false
        setBusy(false)
      }
    }
  }

  return (
    <>
      <View style={[styles.screen, { backgroundColor: colors.background0 }]}>
        <AppHeader onBackPress={onBack} title="存储空间" />
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              colors={[colors.brand]}
              onRefresh={() => {
                if (busy) return
                setRefreshing(true)
                void refresh()
              }}
              refreshing={refreshing}
              tintColor={colors.brand}
            />
          }
          style={{ backgroundColor: colors.background0 }}
        >
          <View style={styles.content}>
            {failed ? (
              <Text accessibilityLiveRegion="polite" style={[styles.note, { color: colors.destructive }]}>
                统计失败，请下拉刷新后重试。
              </Text>
            ) : null}
            <XGUIList size="large">
              {stats?.rows.map(({ label, sizeBytes, count, messages, clear: part }, index) => {
                const [icon, tone] = categoryIcons[messages ? "history" : (part ?? "other")] ?? categoryIcons.other
                const actionable = part !== undefined && !!count
                return (
                  <XGUIListItem
                    key={label}
                    title={label}
                    titleFontSize={16}
                    value={formatStorageSize(sizeBytes)}
                    separator={index > 0}
                    icon={({ size }) => <AppIcon icon={icon} color={colors[tone]} size={size} />}
                    disabled={busy || failed}
                    onPress={
                      actionable ? () => confirm({ label, title: "清理" + label, parts: [part] }) : undefined
                    }
                  />
                )
              })}
              <XGUIListItem
                icon={({ size }) => <AppIcon icon={Database01Icon} color={colors.brand} size={size} />}
                title="合计"
                separator={!!stats}
                titleFontSize={16}
                value={stats ? formatStorageSize(stats.totalBytes) : failed ? "暂不可用" : "统计中…"}
              />
            </XGUIList>
            <XGUIList size="large">
              {service.actions.map((action, index) => (
                <XGUIListItem
                  key={action.title}
                  centerContent
                  destructive
                  disabled={busy || failed || !stats || stats.cacheBytes === 0}
                  icon={({ color, size }) => <AppIcon icon={Delete02Icon} color={color} size={size} />}
                  separator={index > 0}
                  onPress={() => confirm(action)}
                  title={action.title}
                  titleFontSize={16}
                />
              ))}
            </XGUIList>
          </View>
        </ScrollView>
      </View>
      <XGUIActionSheet
        actions={
          pending
            ? [
                {
                  deferUntilClosed: true,
                  destructive: true,
                  label: "清理" + pending.label,
                  onBeforePress: service.showClearingToast
                    ? () => toast.show({ duration: 0, message: "正在清理", type: "loading" })
                    : undefined,
                  onPress: () => void clear(pending),
                },
              ]
            : []
        }
        description={service.note}
        onOpenChange={(open) => {
          if (!open) setRequest(null)
        }}
        open={!!pending}
        title={pending ? "清理" + pending.label : "确认清理"}
      />
    </>
  )
}

const styles = StyleSheet.create({
  content: {
    alignSelf: "center",
    maxWidth: 440,
    width: "100%",
  },
  note: {
    fontSize: 14,
    lineHeight: 20,
    paddingHorizontal: 16,
    paddingTop: 12,
    textAlign: "center",
  },
  screen: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 24,
  },
})
