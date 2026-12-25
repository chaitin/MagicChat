import { NavigationBar } from "expo-navigation-bar"
import { StatusBar } from "expo-status-bar"
import { StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { ConnectionTitle } from "@/components/navigation/connection-title"
import { type ResolvedResource } from "@/core/resource-models"
import { XGUIButton, XGUIGallery, XGUILoadingIcon, XGUIPreviewBar } from "@/xgui"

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
  const connection = <ConnectionTitle color="#fff" />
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

      {resource ? (
        <XGUIGallery
          accessibilityLabel="图片预览"
          barCenter={connection}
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
      ) : (
        <XGUIPreviewBar onClose={onClose}>{connection}</XGUIPreviewBar>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { backgroundColor: "#000", flex: 1 },
  loading: {
    alignItems: "center",
    flex: 1,
    gap: 18,
    justifyContent: "center",
  },
  errorText: { color: "#fff", fontSize: 15, lineHeight: 23, maxWidth: 280, textAlign: "center" },
})
