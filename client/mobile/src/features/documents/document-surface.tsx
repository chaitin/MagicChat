import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useState,
  type Dispatch,
  type PropsWithChildren,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

type Surface = { focused: boolean; children: ReactNode; onBack: () => void };
type Surfaces = Map<string, Surface>;
const Host = createContext<Dispatch<SetStateAction<Surfaces>> | null>(null);
const RetainedSurface = createContext(false);

export function useRetainedDocumentSurface() {
  return useContext(RetainedSurface);
}

function SurfaceView({ focused, children, onBack }: Surface) {
  const { width } = useWindowDimensions();
  // This sibling is outside RNSScreen and cannot receive its pop recognizer.
  // Limit our replacement to the leading edge so WebView scrolling, selection
  // and editor gestures elsewhere still belong to the provider.
  const back = Gesture.Pan()
    .enabled(Platform.OS === "ios" && focused)
    .hitSlop({ left: 0, width: 24 })
    .maxPointers(1)
    .activeOffsetX(12)
    .failOffsetX(-8)
    .failOffsetY([-16, 16])
    .runOnJS(true)
    .onEnd((event, success) => {
      if (
        success &&
        focused &&
        (event.translationX > width * 0.3 ||
          (event.translationX > 24 && event.velocityX > 500))
      )
        onBack();
    });
  return (
    <GestureDetector gesture={back}>
      <View
        collapsable={false}
        style={[StyleSheet.absoluteFill, !focused && { opacity: 0 }]}
        pointerEvents={focused ? "auto" : "none"}
        accessibilityViewIsModal={focused}
        accessibilityElementsHidden={!focused}
        importantForAccessibility={focused ? "auto" : "no-hide-descendants"}
      >
        {children}
      </View>
    </GestureDetector>
  );
}

// A preloaded native stack screen is detached from the iOS window. WKWebView
// doesn't even create its browser there. Keep the actual native surface mounted
// beside the stack; the route still owns navigation, credentials and teardown.
export function DocumentSurfaceHost({ children }: PropsWithChildren) {
  const [surfaces, update] = useState<Surfaces>(() => new Map());
  return (
    <Host.Provider value={update}>
      <RetainedSurface.Provider value={surfaces.size > 0}>
        {children}
      </RetainedSurface.Provider>
      {Array.from(surfaces, ([id, surface]) => (
        <SurfaceView key={id} {...surface} />
      ))}
    </Host.Provider>
  );
}

export function DocumentSurface({ focused, children, onBack }: Surface) {
  const update = useContext(Host);
  const id = useId();
  useLayoutEffect(() => {
    update?.((previous) =>
      new Map(previous).set(id, { focused, children, onBack }),
    );
  }, [update, id, focused, children, onBack]);
  useLayoutEffect(
    () => () => {
      update?.((previous) => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
    },
    [update, id],
  );
  return update ? null : children;
}
