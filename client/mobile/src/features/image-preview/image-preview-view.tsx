import { NavigationBar } from "expo-navigation-bar"
import { StatusBar } from "expo-status-bar"
import { StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Text } from "@/components/mi-sans-text"
import { ConnectionTitle } from "@/components/navigation/connection-title"
import { type ResolvedResource } from "@/core/resource-models"
import { XGUIButton, XGUIGallery, XGUILoadingIcon } from "@/xgui"

export function ImagePreviewView({ resource, error, isSaving, onRetry, onSave, onSwipeLeft, onSwipeRight, onClose, onError }: {
  resource: ResolvedResource | null
  error?: Error | null
  isSaving: boolean
  onRetry: () => void
  onSave: () => void
  onClose: () => void
  onError: () => void
  onSwipeLeft?: () => void
  onSwipeRight?: () => void
}) {
  const insets = useSafeAreaInsets()
  return (
    <View style={styles.screen}>
      <StatusBar hidden />
      <NavigationBar hidden={false} style="dark" />

      {!resource ? (
        <View style={styles.loading}>
          {error ? (
            <>
              <Text style={styles.errorText}>{error.message}</Text>
              <XGUIButton
                onPress={onRetry}
                size="mini"
                variant="primary"
              >
                重新加载
              </XGUIButton>
            </>
          ) : (
            <XGUILoadingIcon color="#fff" size={40} />
          )}
        </View>
      ) : null}

      {!resource ? (
        <View pointerEvents="none" style={{ alignItems: "center", left: 72, position: "absolute", right: 72, top: Math.max(insets.top, 12) }}>
          <ConnectionTitle color="#fff" />
        </View>
      ) : null}

      {resource ? (
        <XGUIGallery
          accessibilityLabel="图片预览"
          header={<ConnectionTitle color="#fff" />}
          onError={onError}
          onOpenChange={(open) => {
            if (!open) onClose()
          }}
          onSwipeLeft={onSwipeLeft}
          onSwipeRight={onSwipeRight}
          onSave={onSave}
          open
          saving={isSaving}
          source={{ uri: resource.uri }}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { backgroundColor: "#000", flex: 1 },
  loading: {
    alignItems: "center",
    bottom: 0,
    gap: 18,
    justifyContent: "center",
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  errorText: { color: "#fff", fontSize: 15, lineHeight: 23, maxWidth: 280, textAlign: "center" },
})
