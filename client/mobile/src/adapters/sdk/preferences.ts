import AsyncStorage from "@react-native-async-storage/async-storage"
import { createPreferences } from "@magicchat/client-sdk/preferences"

export const preferences = createPreferences(AsyncStorage)
export const preferenceStrings = preferences.strings
