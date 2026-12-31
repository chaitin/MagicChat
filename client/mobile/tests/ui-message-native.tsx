// Standalone simulator fixture using production card and meeting components.
import React, { useState } from "react"
import { renderRootComponent } from "expo-router/build/renderRootComponent"
import { Pressable, ScrollView, Text, View, LogBox } from "react-native"
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context"
import {
  AppThemeProvider,
  useAppTheme,
} from "../src/providers/app-theme-provider"
import { UIMessageCard } from "../src/features/conversation/messages/ui-message"
import { MeetingsView } from "../src/features/rtc/meetings-screen"
import { ResourceCardContent } from "../src/components/resource-card-content"
import type { UIChoiceView, UIMessage } from "../src/adapters/sdk/ui-message"
import { useXGUITheme } from "../src/xgui"
LogBox.ignoreAllLogs()
function Fixture() {
  const { colors } = useXGUITheme()
  const theme = useAppTheme()
  const [mode, setMode] = useState("confirm")
  const [horizontal, setHorizontal] = useState(true)
  const [view, setView] = useState<UIChoiceView>({
    answer: [],
    status: "ready",
  })
  const [submissions, setSubmissions] = useState(0)
  const [action, setAction] = useState("")
  const body: UIMessage = {
    type: "ui",
    version: 1,
    blocks: [
      {
        type: "choice",
        title: "安排下一次发布",
        selection: mode === "multiple" ? "multiple" : "single",
        submit_mode: mode === "immediate" ? "immediate" : "confirm",
        layout: horizontal ? "row" : "column",
        options: Array.from({ length: 10 }, (_, i) => ({
          id: `o${i}`,
                    color: i === 0 ? "green" : i === 1 ? "red" : i === 2 ? "blue" : i === 3 ? "amber" : i === 4 ? "purple" : i === 5 ? "neutral" : undefined,
          label:
            i === 9
              ? "最后一个较长的选项也应完整显示并自动换行"
              : `选项${i + 1}`,
        })),
      },
    ],
  }
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background0 }}>
      <View
        style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 8 }}
      >
        {[
          ["confirm", "单选确认"],
          ["immediate", "单选直提"],
          ["multiple", "多选"],
          ["meetings", "会议首页"],
        ].map(([key, title]) => (
          <Pressable
            key={key}
            accessibilityRole="button"
            accessibilityLabel={title}
            onPress={() => {
              setMode(key)
              setView({ answer: [], status: "ready" })
              setSubmissions(0)
              setAction("")
            }}
            style={{
              padding: 10,
              backgroundColor: colors.background2,
              borderRadius: 8,
            }}
          >
            <Text style={{ color: colors.textPrimary }}>{title}</Text>
          </Pressable>
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="切换排列"
          onPress={() => setHorizontal(!horizontal)}
          style={{ padding: 10 }}
        >
          <Text style={{ color: colors.textPrimary }}>切换排列</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="切换主题"
          onPress={() =>
            theme.setPreference(
              theme.resolvedScheme === "dark" ? "light" : "dark",
            )
          }
          style={{ padding: 10 }}
        >
          <Text style={{ color: colors.textPrimary }}>切换主题</Text>
        </Pressable>
      </View>
      {mode === "meetings" ? (
        <MeetingsView
          enabled
          onBack={() => setMode("confirm")}
          onAction={setAction}
        />
      ) : (
        <ScrollView contentContainerStyle={{ padding: 12, gap: 12 }}>
          <UIMessageCard
            key={mode}
            body={body}
            messageId={mode}
            currentUserId="fixture"
            server={{ id: "fixture", url: "https://example.invalid" }}
            resourceStates={new Map()}
            onImagePress={() => {}}
            choice={view}
            onSubmitChoice={async (ids) => {
              setSubmissions((n) => n + 1)
              setView({ answer: ids, status: "ready" })
            }}
          />
          <Text style={{ color: colors.textPrimary }}>
            提交次数：{submissions}
          </Text>
          <ResourceCardContent
            title="发布计划"
            presentation={{
              icon: "document",
              tone: "blue",
              label: "在线文档",
              badge: "在线",
              action: "打开文档",
            }}
          />
          <ResourceCardContent
            title="视频会议"
            presentation={{
              icon: "video",
              tone: "blue",
              label: "视频会议",
              badge: "会议邀请",
              action: "打开会议",
            }}
          />
        </ScrollView>
      )}
      {!!action && (
        <Text
          accessibilityRole="alert"
          style={{ padding: 12, color: colors.textPrimary }}
        >
          打开操作：{action}
        </Text>
      )}
    </SafeAreaView>
  )
}
renderRootComponent(() => (
  <SafeAreaProvider>
    <AppThemeProvider>{() => <Fixture />}</AppThemeProvider>
  </SafeAreaProvider>
))
