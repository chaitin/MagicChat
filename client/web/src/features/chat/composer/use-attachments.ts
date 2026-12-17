import * as React from "react"
import { toast } from "sonner"
import type { ClientMessage, ImageCaptionType } from "@/lib/client-data-api"
import {
  compressImageForMessage,
  imageMessageMaxBytes,
  isAcceptedImageMessageFile,
} from "@/lib/image-message"
import { getFileMessageUploadError } from "@/lib/file-message"
import { getVideoMessageUploadError } from "@/lib/video-message"
import { getClipboardImageFile } from "@/lib/conversation-composer"

export type AttachmentActions = {
  onSendFile: (file: File) => Promise<ClientMessage | null>
  onSendImage: (
    image: File,
    caption: string,
    captionType: ImageCaptionType
  ) => Promise<ClientMessage | null>
  onSendVideo?: (
    video: File,
    caption: string,
    captionType: ImageCaptionType
  ) => Promise<ClientMessage | null>
}
export function useAttachments({
  onSendFile,
  onSendImage,
  onSendVideo,
  sending,
}: AttachmentActions & { sending: boolean }) {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const imageInputRef = React.useRef<HTMLInputElement | null>(null)
  const videoInputRef = React.useRef<HTMLInputElement | null>(null)
  const videoSendInFlightRef = React.useRef(false)
  const [fileDialogOpen, setFileDialogOpen] = React.useState(false)
  const [imageDialogOpen, setImageDialogOpen] = React.useState(false)
  const [videoDialogOpen, setVideoDialogOpen] = React.useState(false)
  const [videoSending, setVideoSending] = React.useState(false)
  const [imagePreparing, setImagePreparing] = React.useState(false)
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null)
  const [selectedImage, setSelectedImage] = React.useState<File | null>(null)
  const [imageCaption, setImageCaption] = React.useState("")
  const [selectedVideo, setSelectedVideo] = React.useState<File | null>(null)
  const [videoCaption, setVideoCaption] = React.useState("")
  function openDroppedFile(file: File) {
    if (sending || imagePreparing) {
      return
    }

    if (isAcceptedImageMessageFile(file)) {
      void prepareSelectedImage(file)
      return
    }

    prepareSelectedFile(file)
  }
  function handleFileButtonClick() {
    fileInputRef.current?.click()
  }

  function handleImageButtonClick() {
    imageInputRef.current?.click()
  }

  function handleVideoButtonClick() {
    videoInputRef.current?.click()
  }

  function handleVideoInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const video = event.target.files?.[0] ?? null
    event.target.value = ""
    if (!video) return
    const validationError = getVideoMessageUploadError(video)
    if (validationError) {
      toast.error(validationError)
      return
    }
    setSelectedVideo(video)
    setVideoCaption("")
    setVideoDialogOpen(true)
  }

  function handleFileInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null

    event.target.value = ""

    if (!file) {
      return
    }

    prepareSelectedFile(file)
  }

  function prepareSelectedFile(file: File) {
    const validationError = getFileMessageUploadError(file)

    if (validationError) {
      setSelectedFile(null)
      setFileDialogOpen(false)
      toast.error(validationError)
      return
    }

    setSelectedFile(file)
    setFileDialogOpen(true)
  }

  function handleImageInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const image = event.target.files?.[0] ?? null

    event.target.value = ""

    if (!image) {
      return
    }

    void prepareSelectedImage(image)
  }

  function handleComposerPaste(
    event: React.ClipboardEvent<HTMLTextAreaElement>
  ) {
    const image = getClipboardImageFile(event.clipboardData)

    if (!image) {
      return
    }

    event.preventDefault()
    void prepareSelectedImage(image)
  }

  async function prepareSelectedImage(image: File) {
    if (sending || imagePreparing) {
      return
    }

    setImagePreparing(true)
    setSelectedImage(null)
    setImageCaption("")
    setImageDialogOpen(false)

    try {
      const compressedImage = await compressImageForMessage(image)

      if (compressedImage.size > imageMessageMaxBytes) {
        toast.error("图片大于 2MB，无法上传")
        return
      }

      setSelectedImage(compressedImage)
      setImageDialogOpen(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "读取图片失败")
    } finally {
      setImagePreparing(false)
    }
  }

  function handleFileDialogOpenChange(open: boolean) {
    if (sending) {
      return
    }

    setFileDialogOpen(open)

    if (!open) {
      setSelectedFile(null)
    }
  }

  async function handleFileSendConfirm() {
    if (!selectedFile || sending) {
      return
    }

    const message = await onSendFile(selectedFile)

    if (message) {
      setFileDialogOpen(false)
      setSelectedFile(null)
    }
  }

  function handleImageDialogOpenChange(open: boolean) {
    if (sending) {
      return
    }

    setImageDialogOpen(open)

    if (!open) {
      setSelectedImage(null)
      setImageCaption("")
    }
  }

  async function handleImageSendConfirm(caption: string) {
    if (!selectedImage || sending) {
      return
    }

    const message = await onSendImage(selectedImage, caption, "text")

    if (message) {
      setImageDialogOpen(false)
      setSelectedImage(null)
      setImageCaption("")
    }
  }

  function handleVideoDialogOpenChange(open: boolean) {
    if (videoSending) return
    setVideoDialogOpen(open)
    if (!open) {
      setSelectedVideo(null)
      setVideoCaption("")
    }
  }

  async function handleVideoSendConfirm(caption: string) {
    if (!onSendVideo || !selectedVideo || videoSendInFlightRef.current) return
    videoSendInFlightRef.current = true
    setVideoSending(true)
    try {
      const message = await onSendVideo(selectedVideo, caption, "text")
      if (message) {
        setVideoDialogOpen(false)
        setSelectedVideo(null)
        setVideoCaption("")
      }
    } finally {
      videoSendInFlightRef.current = false
      setVideoSending(false)
    }
  }
  return {
    openDroppedFile,
    fileInputRef,
    imageInputRef,
    videoInputRef,
    handleFileInputChange,
    handleImageInputChange,
    handleVideoInputChange,
    handleComposerPaste,
    handleFileButtonClick,
    handleImageButtonClick,
    handleVideoButtonClick,
    imagePreparing,
    selectedFile,
    selectedImage,
    selectedVideo,
    fileDialogOpen,
    imageDialogOpen,
    videoDialogOpen,
    handleFileDialogOpenChange,
    handleImageDialogOpenChange,
    handleVideoDialogOpenChange,
    handleFileSendConfirm,
    handleImageSendConfirm,
    handleVideoSendConfirm,
    imageCaption,
    videoCaption,
    setImageCaption,
    setVideoCaption,
    videoSending,
  }
}
