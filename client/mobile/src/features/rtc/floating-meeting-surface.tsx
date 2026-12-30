import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Keyboard,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import {
  Maximize2,
  Minimize2,
  Phone,
} from "@/components/icons/integration-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "@/components/mi-sans-text";

/** Keep one native media surface while changing only its presentation. */
export function FloatingMeetingSurface({
  mini,
  dock = false,
  systemPiP = false,
  fullScreen = false,
  hidden,
  backgroundColor,
  textColor = "#191919",
  onRestore,
  onCompact,
  onAccessibilityEscape,
  children,
}: {
  mini: boolean;
  dock?: boolean;
  systemPiP?: boolean;
  fullScreen?: boolean;
  hidden: boolean;
  backgroundColor: string;
  textColor?: string;
  onRestore: () => void;
  onCompact?: () => void;
  onAccessibilityEscape: () => void;
  children: ReactNode;
}) {
  const viewport = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const floating = mini || dock;
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", (event) =>
      setKeyboardTop(event.endCoordinates.screenY),
    );
    const hide = Keyboard.addListener("keyboardDidHide", () =>
      setKeyboardTop(null),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const availableBottom = Math.min(
    viewport.height - insets.bottom,
    keyboardTop ?? Infinity,
  );
  const width = Math.max(
    1,
    Math.min(
      dock ? 176 : 320,
      viewport.width - insets.left - insets.right - 16,
      dock ? Infinity : ((availableBottom - insets.top - 16) * 16) / 9,
    ),
  );
  const height = dock ? 48 : (width * 9) / 16;
  const clamp = (point: { x: number; y: number }) => ({
    x: Math.max(
      insets.left + 8,
      Math.min(point.x, viewport.width - insets.right - width - 8),
    ),
    y: Math.max(
      insets.top + 8,
      Math.min(point.y, availableBottom - height - 8),
    ),
  });
  const [position, setPosition] = useState({
    x: viewport.width - insets.right - width - 12,
    y: viewport.height - insets.bottom - height - 96,
  });
  const [controlState, setControlState] = useState({
    mini,
    dock,
    shown: false,
  });
  const controls =
    controlState.mini === mini &&
    controlState.dock === dock &&
    controlState.shown;
  const setControls = useCallback(
    (shown: boolean) => setControlState({ mini, dock, shown }),
    [mini, dock],
  );
  const toggle = () =>
    setControlState((previous) => ({
      mini,
      dock,
      shown: !(
        previous.mini === mini &&
        previous.dock === dock &&
        previous.shown
      ),
    }));
  const latest = useRef({ position, clamp, dock, onRestore, toggle });
  useLayoutEffect(() => {
    latest.current = { position, clamp, dock, onRestore, toggle };
  });
  const start = useRef(position);
  const pan = useMemo(
    () =>
      // PanResponder stores these callbacks; refs are read only during gestures.
      // eslint-disable-next-line react-hooks/refs
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.hypot(gesture.dx, gesture.dy) >= 6,
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          Math.hypot(gesture.dx, gesture.dy) >= 6,
        onPanResponderGrant: () => {
          start.current = latest.current.clamp(latest.current.position);
          setControls(false);
        },
        onPanResponderMove: (_event, gesture) => {
          setControls(false);
          setPosition(
            latest.current.clamp({
              x: start.current.x + gesture.dx,
              y: start.current.y + gesture.dy,
            }),
          );
        },
        onPanResponderRelease: () => {},
        onPanResponderTerminationRequest: () => true,
      }),
    [setControls],
  );
  useEffect(() => {
    if (!controls || !mini) return;
    const timer = setTimeout(() => setControls(false), 3000);
    return () => clearTimeout(timer);
  }, [controls, mini, setControls]);
  const bounded = clamp(position);
  return (
    <View
      accessibilityViewIsModal={!floating && !hidden}
      accessibilityElementsHidden={hidden && !dock}
      importantForAccessibility={
        hidden && !dock ? "no-hide-descendants" : "auto"
      }
      onAccessibilityEscape={onAccessibilityEscape}
      pointerEvents={hidden && !dock ? "none" : "auto"}
      style={
        floating
          ? {
              position: "absolute",
              left: bounded.x,
              top: bounded.y,
              width,
              height,
              backgroundColor: mini ? "#111111" : backgroundColor,
              borderRadius: dock ? 24 : 12,
              overflow: "hidden",
              elevation: 8,
              boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
            }
          : {
              flex: 1,
              // Android WebView defers work under display:none. Keep the warm
              // document attached and measured without covering the application.
              ...(hidden
                ? {
                    position: "absolute" as const,
                    left: -viewport.width - 16,
                    top: 0,
                    width: viewport.width,
                    height: viewport.height,
                  }
                : {}),
              paddingTop: systemPiP || fullScreen ? 0 : insets.top,
              backgroundColor:
                systemPiP || fullScreen ? "#202020" : backgroundColor,
            }
      }
    >
      <View
        accessibilityElementsHidden={dock}
        importantForAccessibility={dock ? "no-hide-descendants" : "auto"}
        style={
          dock
            ? {
                position: "absolute",
                width: viewport.width,
                height: viewport.height,
              }
            : { flex: 1 }
        }
      >
        {children}
      </View>
      {floating && (
        <View
          {...pan.panHandlers}
          collapsable={false}
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        >
          <Pressable
            onPress={() => (dock ? onRestore() : toggle())}
            accessible
            accessibilityRole="button"
            accessibilityLabel={dock ? "返回通话" : "显示小窗控制"}
            accessibilityHint={
              dock ? "轻触返回，按住拖动" : "轻触显示返回按钮，按住拖动"
            }
            accessibilityActions={[
              { name: "activate", label: dock ? "返回通话" : "显示控制" },
              { name: "increment", label: "向下移动" },
              { name: "decrement", label: "向上移动" },
            ]}
            onAccessibilityAction={(event) => {
              const name = event.nativeEvent.actionName;
              if (name === "activate") {
                if (dock) onRestore();
                else toggle();
              } else
                setPosition(
                  clamp({
                    ...position,
                    y: position.y + (name === "increment" ? 32 : -32),
                  }),
                );
            }}
            style={[
              StyleSheet.absoluteFill,
              { zIndex: 1 },
              dock
                ? {
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 10,
                    backgroundColor,
                  }
                : undefined,
            ]}
          >
            {dock && (
              <>
                <Phone size={18} color="#16a36a" pointerEvents="none" />
                <Text
                  style={{ color: textColor, fontSize: 14, fontWeight: "500" }}
                >
                  返回通话
                </Text>
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: "#16a36a",
                  }}
                />
              </>
            )}
          </Pressable>
        </View>
      )}
      {mini && controls && (
        <View
          collapsable={false}
          pointerEvents="box-none"
          style={[
            StyleSheet.absoluteFill,
            {
              zIndex: 2,
              flexDirection: "row",
              gap: 16,
              alignItems: "center",
              justifyContent: "center",
            },
          ]}
        >
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0,0,0,0.18)" },
            ]}
          />
          {onCompact && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="收起为通话条"
              onPress={onCompact}
              style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                backgroundColor: "rgba(20,20,20,0.68)",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Minimize2 size={22} color="white" pointerEvents="none" />
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回完整会议"
            onPress={onRestore}
            style={{
              width: 48,
              height: 48,
              borderRadius: 24,
              backgroundColor: "rgba(20,20,20,0.68)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Maximize2 size={22} color="white" pointerEvents="none" />
          </Pressable>
        </View>
      )}
    </View>
  );
}
