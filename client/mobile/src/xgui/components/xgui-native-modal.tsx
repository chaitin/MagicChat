import { useSyncExternalStore } from "react";
import { Modal, type ModalProps } from "react-native";
import { nativeModalPresentation } from "./xgui-native-modal-state";

export function XGUINativeModal({
  visible,
  animationType,
  ...props
}: ModalProps) {
  const suspended = useSyncExternalStore(
    nativeModalPresentation.subscribe,
    nativeModalPresentation.getSnapshot,
    () => false,
  );
  return (
    <Modal
      {...props}
      // Suspension is presentation only: do not call the owner's close action or
      // mutate the gallery, dialog or toast owner's state.
      visible={visible !== false && !suspended}
      animationType={suspended ? "none" : animationType}
    />
  );
}
