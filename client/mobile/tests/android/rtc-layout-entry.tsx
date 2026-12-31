import React, { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { renderRootComponent } from "expo-router/build/renderRootComponent";
import * as SplashScreen from "expo-splash-screen";
import { AppThemeProvider } from "@/providers/app-theme-provider";
import { RTCMediaView } from "@/features/rtc/rtc-media-view.native";
import type { MobileRTCMedia } from "@/features/rtc/rtc-media.native";
import type { RTCSession } from "@/domain/rtc/rtc";

// Isolated visual fixture: real production tiles with cameras disabled.
// No server credentials, network participants, or media capture are needed.
function LayoutPreview() {
  const [count, setCount] = useState(4);
  useEffect(() => { void SplashScreen.hideAsync(); }, []);
  const media = useMemo(() => {
    const peers = Array.from({ length: count }, (_, i) => ({
      identity: `visual-${i}`, name: i === 1 ? "长名称参会成员 · 产品设计" : `参会成员 ${i + 1}`,
      videoTrackPublications: new Map(),
    }));
    return {
      room: { localParticipant: peers[0], remoteParticipants: new Map(peers.slice(1).map((p) => [p.identity, p])), activeSpeakers: [peers[1]] },
      subscribe: () => () => {}, getSnapshot: () => 0, setVisibleVideos() {},
    } as unknown as MobileRTCMedia;
  }, [count]);
  const session = { id: "visual-layout", members: [], connections: [] } as unknown as RTCSession;
  return <SafeAreaView style={{ flex: 1, backgroundColor: "#202020" }}>
    <View style={{ flexDirection: "row", padding: 8, gap: 8 }}>
      {[2, 4, 9, 25].map((n) => <Pressable key={n} accessibilityRole="button" accessibilityLabel={`${n}人布局`} onPress={() => setCount(n)} style={{ padding: 12, borderRadius: 8, backgroundColor: n === count ? "#0d9488" : "#303030" }}><Text style={{ color: "white" }}>{n} 人</Text></Pressable>)}
    </View>
    <RTCMediaView key={count} media={media} session={session} />
    <View style={{ height: 112, padding: 16, backgroundColor: "#f5f5f5", gap: 12 }}>
      <Text style={{ color: "#444", fontSize: 16 }}>会议 · {count} 位成员</Text>
      <Text style={{ color: "#666" }}>布局验收：关闭摄像头的参会成员</Text>
    </View>
  </SafeAreaView>;
}
renderRootComponent(() => <SafeAreaProvider><AppThemeProvider>{() => <LayoutPreview />}</AppThemeProvider></SafeAreaProvider>);
