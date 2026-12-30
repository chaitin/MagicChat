import {
  Attachment,
  CalendarCheck,
  Contact,
  Copy,
  Dot,
  Download,
  ExternalLink,
  LoaderCircle,
  MessagesSquare,
  PauseCircle,
  PlayCircle,
  Sticker,
  Voice,
  type IconProps,
} from "@/components/icons"

const icons = {
  task: CalendarCheck,
  contact: Contact,
  dot: Dot,
  attachment: Attachment,
  copy: Copy,
  download: Download,
  loading: LoaderCircle,
  link: ExternalLink,
  forward: MessagesSquare,
  voice: Voice,
  play: PlayCircle,
  pause: PauseCircle,
  sticker: Sticker,
}

export function MessageContentIcon({
  kind,
  ...props
}: IconProps & { kind: keyof typeof icons }) {
  const Icon = icons[kind]
  return <Icon {...props} />
}
