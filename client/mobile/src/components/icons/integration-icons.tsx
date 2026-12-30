import type { SvgProps } from "react-native-svg";
import { View } from "react-native";
import { AppIcon, type IconData } from "./app-icon";
function createIcon(icon: IconData) {
  return function Icon({
    color = "currentColor",
    size = 24,
    strokeWidth = 2,
    style,
  }: SvgProps & { size?: number }) {
    return (
      <View style={style}>
        <AppIcon
          icon={icon}
          color={String(color)}
          size={size}
          strokeWidth={Number(strokeWidth)}
        />
      </View>
    );
  };
}
import ArrowUpRightData from "@hugeicons/core-free-icons/dist/esm/ArrowUpRight01Icon";
export const ArrowUpRight = createIcon(ArrowUpRightData);
import ChevronRightData from "@hugeicons/core-free-icons/dist/esm/ChevronRightIcon";
export const ChevronRight = createIcon(ChevronRightData);
import FileCode2Data from "@hugeicons/core-free-icons/dist/esm/FileCodeIcon";
export const FileCode2 = createIcon(FileCode2Data);
import FileTextData from "@hugeicons/core-free-icons/dist/esm/FileTextIcon";
export const FileText = createIcon(FileTextData);
import FileType2Data from "@hugeicons/core-free-icons/dist/esm/File01Icon";
export const FileType2 = createIcon(FileType2Data);
import LayoutGridData from "@hugeicons/core-free-icons/dist/esm/LayoutGridIcon";
export const LayoutGrid = createIcon(LayoutGridData);
import Maximize2Data from "@hugeicons/core-free-icons/dist/esm/MaximizeScreenIcon";
export const Maximize2 = createIcon(Maximize2Data);
import Minimize2Data from "@hugeicons/core-free-icons/dist/esm/MinimizeScreenIcon";
export const Minimize2 = createIcon(Minimize2Data);
import PanelsTopLeftData from "@hugeicons/core-free-icons/dist/esm/LayoutPanelTopIcon";
export const PanelsTopLeft = createIcon(PanelsTopLeftData);
import PhoneData from "@hugeicons/core-free-icons/dist/esm/PhoneIcon";
export const Phone = createIcon(PhoneData);
import PictureInPicture2Data from "@hugeicons/core-free-icons/dist/esm/PictureInPictureOnIcon";
export const PictureInPicture2 = createIcon(PictureInPicture2Data);
import PresentationData from "@hugeicons/core-free-icons/dist/esm/Presentation01Icon";
export const Presentation = createIcon(PresentationData);
import RefreshCwData from "@hugeicons/core-free-icons/dist/esm/RefreshCwIcon";
export const RefreshCw = createIcon(RefreshCwData);
import SwitchCameraData from "@hugeicons/core-free-icons/dist/esm/CameraRotated01Icon";
export const SwitchCamera = createIcon(SwitchCameraData);
import Table2Data from "@hugeicons/core-free-icons/dist/esm/Table01Icon";
export const Table2 = createIcon(Table2Data);
import VideoData from "@hugeicons/core-free-icons/dist/esm/Video01Icon";
export const Video = createIcon(VideoData);
import WorkflowData from "@hugeicons/core-free-icons/dist/esm/WorkflowIcon";
export const Workflow = createIcon(WorkflowData);
