import { useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { Text } from "@/components/mi-sans-text";
import { XGUIButton, useXGUITheme } from "@/xgui";
import type { RTCController, RTCSession } from "@/adapters/sdk/meetings";
import type { MobileRTCMedia } from "./rtc-media";

/** Private audio calls use native controls and the account-owned RTC runtime. */
export function PrivateCallPage({
  controller,
  media,
  session,
  incoming,
  mini = false,
}: {
  controller: RTCController;
  media: MobileRTCMedia;
  session: RTCSession;
  incoming: boolean;
  mini?: boolean;
}) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const { colors } = useXGUITheme();
  const textColor = mini ? "#ffffff" : colors.textPrimary;
  const [speaker, setSpeaker] = useState(false);
  const [problem, setProblem] = useState("");
  const [routing, setRouting] = useState(false);
  const ended = session.status === "ended";
  const elsewhere =
    !incoming &&
    !!session.lease?.connection_id &&
    session.connection?.id !== session.lease.connection_id;
  const run = (action: () => Promise<unknown>) => {
    setProblem("");
    void action().catch((error) =>
      setProblem(error instanceof Error ? error.message : "通话操作失败"),
    );
  };
  const status = ended
    ? "通话已结束"
    : incoming
      ? "语音来电"
      : elsewhere
        ? "通话在其他设备进行中"
        : state.recovering
          ? "正在重新连接…"
          : state.mediaActive
            ? "已连接"
            : state.joining
              ? "正在连接…"
              : session.status === "active"
                ? "通话未连接"
                : "正在呼叫…";
  return (
    <View
      style={{
        flex: 1,
        justifyContent: "center",
        padding: mini ? 8 : 24,
        gap: mini ? 8 : 24,
      }}
    >
      <Text
        style={{
          color: textColor,
          fontSize: 16,
          textAlign: "center",
        }}
      >
        {(session.members ?? [])
          .filter(
            (member) =>
              (member.principal_id ?? member.user_id) !== controller.userId,
          )
          .map((member) => member.name)
          .join("、") || "语音通话"}
      </Text>
      <Text
        accessibilityLiveRegion="polite"
        style={{ color: textColor, textAlign: "center" }}
      >
        {status}
      </Text>
      {!mini && (
        <>
          {!!(problem || state.error) && (
            <Text accessibilityRole="alert">{problem || state.error}</Text>
          )}
          {incoming && !ended ? (
            <>
              <XGUIButton
                disabled={state.busy}
                onPress={() => run(() => controller.accept(session))}
              >
                接听
              </XGUIButton>
              <XGUIButton
                variant="danger"
                disabled={state.busy}
                onPress={() => run(() => controller.reject(session))}
              >
                拒绝
              </XGUIButton>
            </>
          ) : ended ? (
            <XGUIButton onPress={() => controller.close()}>关闭</XGUIButton>
          ) : (
            <>
              {elsewhere && (
                <XGUIButton
                  disabled={state.busy}
                  onPress={() => run(() => controller.takeover())}
                >
                  接管通话
                </XGUIButton>
              )}
              {!state.mediaActive &&
                !elsewhere &&
                session.status === "active" &&
                session.allowed_actions.includes("join") && (
                  <XGUIButton
                    disabled={state.busy || state.joining || state.recovering}
                    onPress={() => run(() => controller.join(session))}
                  >
                    加入通话
                  </XGUIButton>
                )}
              {state.mediaActive && (
                <>
                  <XGUIButton
                    variant="secondary"
                    disabled={state.busy || state.recovering}
                    onPress={() => run(() => controller.toggleMicrophone())}
                  >
                    {state.microphone ? "静音" : "开启麦克风"}
                  </XGUIButton>
                  <XGUIButton
                    variant="secondary"
                    disabled={routing || state.recovering}
                    onPress={() => {
                      setRouting(true);
                      run(async () => {
                        try {
                          await media.speaker(!speaker);
                          setSpeaker(!speaker);
                        } finally {
                          setRouting(false);
                        }
                      });
                    }}
                  >
                    {speaker ? "关闭免提" : "开启免提"}
                  </XGUIButton>
                </>
              )}
              <XGUIButton
                variant="danger"
                disabled={state.leaving}
                onPress={() => run(() => controller.leave(true))}
              >
                挂断
              </XGUIButton>
            </>
          )}
        </>
      )}
    </View>
  );
}
