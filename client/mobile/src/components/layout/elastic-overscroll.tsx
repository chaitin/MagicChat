import { useEffect, type ReactElement } from "react"
import {
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native"
import { Gesture, GestureDetector, type GestureType } from "react-native-gesture-handler"
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"

import {
  canStartElasticOverscroll,
  getElasticTranslation,
} from "@/components/layout/elastic-overscroll-model"

export type ElasticScrollBindings = {
  onContentSizeChange: (width: number, height: number) => void
  onLayout: (event: LayoutChangeEvent) => void
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  scrollEventThrottle: number
}

export function ElasticOverscroll({
  children,
  disableTop = false,
  waitForGesture,
}: {
  children: (bindings: ElasticScrollBindings) => ReactElement
  disableTop?: boolean
  waitForGesture?: GestureType
}) {
  const offsetY = useSharedValue(0)
  const viewportHeight = useSharedValue(0)
  const contentHeight = useSharedValue(0)
  const translationY = useSharedValue(0)
  const touchStartX = useSharedValue(0)
  const touchStartY = useSharedValue(0)
  const active = useSharedValue(true)

  useEffect(() => {
    active.set(true)
    return () => {
      active.set(false)
      cancelAnimation(translationY)
    }
  }, [active, translationY])

  const bindings: ElasticScrollBindings = {
    onContentSizeChange: (_width, height) => { contentHeight.value = height },
    onLayout: (event) => { viewportHeight.value = event.nativeEvent.layout.height },
    onScroll: (event) => { offsetY.value = Math.max(0, event.nativeEvent.contentOffset.y) },
    scrollEventThrottle: 16,
  }

  const nativeGesture = Gesture.Native()
  const panGesture = Gesture.Pan()
    .manualActivation(true)
    .onTouchesDown((event) => {
      const touch = event.allTouches[0]
      if (!touch) return
      touchStartX.value = touch.absoluteX
      touchStartY.value = touch.absoluteY
    })
    .onTouchesMove((event, stateManager) => {
      const touch = event.allTouches[0]
      if (!touch) return

      const dragX = touch.absoluteX - touchStartX.value
      const dragY = touch.absoluteY - touchStartY.value
      if (Math.abs(dragX) > 12 && Math.abs(dragX) > Math.abs(dragY)) {
        stateManager.fail()
        return
      }
      if (Math.abs(dragY) <= 4) return
      // 顶部下拉交给原生刷新控件，避免刷新时列表再跟着手势位移。
      if (disableTop && dragY > 0) {
        stateManager.fail()
        return
      }

      if (
        canStartElasticOverscroll(dragY, {
          contentHeight: contentHeight.value,
          offsetY: offsetY.value,
          viewportHeight: viewportHeight.value,
        })
      ) {
        stateManager.activate()
      } else {
        stateManager.fail()
      }
    })
    .onUpdate((event) => {
      if (!active.value) return
      translationY.set(getElasticTranslation(event.translationY, {
        contentHeight: contentHeight.value,
        offsetY: offsetY.value,
        viewportHeight: viewportHeight.value,
      }))
    })
    .onFinalize(() => {
      if (!active.value) return
      translationY.set(withTiming(0, {
        duration: 220,
        easing: Easing.out(Easing.cubic),
      }))
    })
    .simultaneousWithExternalGesture(nativeGesture)
  nativeGesture.simultaneousWithExternalGesture(panGesture)
  // 只在命中子手势时等待；否则边界处几 dp 的抖动就会被识别为回弹拖动。
  if (waitForGesture) {
    panGesture.requireExternalGestureToFail(waitForGesture)
    nativeGesture.requireExternalGestureToFail(waitForGesture)
  }
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translationY.value }],
  }))

  if (Platform.OS !== "android") return <View style={styles.fill}>{children(bindings)}</View>

  return (
    <GestureDetector gesture={panGesture}>
      <Animated.View style={[styles.fill, animatedStyle]}>
        <GestureDetector gesture={nativeGesture}>
          {children(bindings)}
        </GestureDetector>
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1, minHeight: 0 } })
