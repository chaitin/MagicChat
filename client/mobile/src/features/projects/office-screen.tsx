import { useRTCModuleActions } from "@/features/rtc/rtc-provider";
import { useRouter, type Href } from "expo-router";
import { useXGUIToast } from "@/xgui";
import { type OfficeEntryKey, OfficeView } from "./office-view";

export function OfficeScreen() {
  const router = useRouter();
  const toast = useXGUIToast();
  const meetings = useRTCModuleActions();

  function handleEntryPress(key: OfficeEntryKey) {
    if (key === "meetings") {
      if (meetings) router.push("/office/meetings" as Href);
      return;
    }
    if (key === "documents") {
      router.push("/office/documents" as Href);
      return;
    }
    if (key === "projects") {
      router.push("/office/projects" as Href);
      return;
    }

    toast.show({
      duration: 1_000,
      message: "暂不支持查看",
      modal: false,
      type: "text",
    });
  }

  return <OfficeView onEntry={handleEntryPress} meetingsEnabled={!!meetings} />;
}
