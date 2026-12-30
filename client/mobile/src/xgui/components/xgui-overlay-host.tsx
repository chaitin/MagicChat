import { nativeModalPresentation } from "./xgui-native-modal-state";
import {
  createContext,
  useCallback,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
  type Ref,
} from "react";
import { BackHandler, StyleSheet, View } from "react-native";

type OverlayEntry = {
  id: number;
  content: ReactNode;
  priority: number;
  modal?: boolean;
  onRequestClose?: () => void;
};
export type XGUIOverlayHostHandle = { requestClose: () => boolean };
type OverlayContextValue = {
  remove: (id: number) => void;
  upsert: (entry: OverlayEntry) => void;
  requestClose: () => boolean;
};

const OverlayContext = createContext<OverlayContextValue | null>(null);
let nextOverlayId = 0;

export function XGUIOverlayHost({
  children,
  ref,
}: {
  children: ReactNode;
  ref?: Ref<XGUIOverlayHostHandle>;
}) {
  const [entries, setEntries] = useState<OverlayEntry[]>([]);
  const upsert = useCallback((entry: OverlayEntry) => {
    setEntries((current) => {
      const index = current.findIndex((item) => item.id === entry.id);
      if (index < 0) return [...current, entry];
      const updated = [...current];
      updated[index] = entry;
      return updated;
    });
  }, []);
  const remove = useCallback((id: number) => {
    setEntries((current) => current.filter((item) => item.id !== id));
  }, []);
  const sortedEntries = [...entries].sort((a, b) => a.priority - b.priority);
  const modalIndex = sortedEntries.reduce(
    (top, entry, index) => (entry.modal ? index : top),
    -1,
  );
  const currentEntries = useRef(sortedEntries);
  useLayoutEffect(() => {
    currentEntries.current = sortedEntries;
  }, [sortedEntries]);
  const requestClose = useCallback(() => {
    const entries = currentEntries.current;
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      if (entry.onRequestClose) {
        entry.onRequestClose();
        return true;
      }
      if (entry.modal) return true;
    }
    return false;
  }, []);
  const value = useMemo(
    () => ({ remove, upsert, requestClose }),
    [remove, upsert, requestClose],
  );
  useLayoutEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      requestClose,
    );
    return () => subscription.remove();
  }, [requestClose]);
  const closeTop = sortedEntries.at(-1)?.onRequestClose;
  // 原生 Modal 会接管 Android 返回键，交给最上层菜单走与「取消」相同的退场流程。
  useImperativeHandle(
    ref,
    () => ({
      requestClose() {
        if (!closeTop) return false;
        closeTop();
        return true;
      },
    }),
    [closeTop],
  );

  return (
    <OverlayContext.Provider value={value}>
      <View style={styles.root}>
        <View
          style={styles.root}
          pointerEvents={modalIndex < 0 ? "auto" : "none"}
          accessibilityElementsHidden={modalIndex >= 0}
          importantForAccessibility={
            modalIndex >= 0 ? "no-hide-descendants" : "auto"
          }
        >
          {children}
        </View>
        {sortedEntries.map((entry, index) => (
          <View
            key={entry.id}
            pointerEvents={index < modalIndex ? "none" : "box-none"}
            accessibilityViewIsModal={entry.modal}
            accessibilityElementsHidden={index < modalIndex}
            importantForAccessibility={
              index < modalIndex ? "no-hide-descendants" : "auto"
            }
            style={[StyleSheet.absoluteFill, { zIndex: index + 1 }]}
          >
            {entry.content}
          </View>
        ))}
      </View>
    </OverlayContext.Provider>
  );
}

export function XGUIOverlay({
  children,
  priority = 0,
  modal = false,
  onRequestClose,
}: {
  children: ReactNode;
  modal?: boolean;
  priority?: number;
  onRequestClose?: () => void;
}) {
  const context = useContext(OverlayContext);
  if (!context)
    throw new Error("XGUIOverlay must be used within XGUIOverlayHost");
  const [id] = useState(() => ++nextOverlayId);

  useLayoutEffect(
    () => (modal ? nativeModalPresentation.suspend() : undefined),
    [modal],
  );

  useLayoutEffect(() => {
    context.upsert({ content: children, id, priority, modal, onRequestClose });
  }, [children, context, id, priority, modal, onRequestClose]);
  useLayoutEffect(() => () => context.remove(id), [context, id]);

  return null;
}

const styles = StyleSheet.create({ root: { flex: 1 } });

export function useXGUIOverlayBackHandler(fallback: () => boolean) {
  const context = useContext(OverlayContext);
  return useCallback(
    () => context?.requestClose() || fallback(),
    [context, fallback],
  );
}
