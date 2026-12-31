import type { BrowserWindow } from "electron"
import type { MeetingLaunch } from "../../../../shared/meeting-page"
import {
  ACCOUNT_DATA_CHANNELS,
  type AddGroupMembersInput,
  type RTCRequestInput,
  type AddProjectTaskCommentInput,
  type BindConversationProjectInput,
  type CreateProjectInput,
  type CreateProjectTaskInput,
  type ConversationTargetInput,
  type LocalAttachmentPageInput,
  type LocalMessageContextInput,
  type LocalMessagesAfterInput,
  type LocalConversationPageInput,
  type ManageGroupInput,
  type AvatarRequest,
  type CreateGroupConversationInput,
  type CreateMessageTopicInput,
  type DismissConversationInput,
  type LocalSearchInput,
  type ListConversationsInput,
  type ListProjectMembersInput,
  type ListProjectTaskActivitiesInput,
  type ListProjectTasksInput,
  type ProjectTaskTargetInput,
  type UploadProjectTaskImageInput,
  type ReadProjectTaskImageInput,
  type UpdateProjectTaskInput,
  type MarkConversationReadInput,
  type MessageReactionUsersInput,
  type ResolveUserNamesInput,
  type RetryMessageInput,
  type ForwardMessagesInput,
  type RevokeMessageInput,
  type SendConversationStatusInput,
  type SendFileMessageInput,
  type SendImageMessageInput,
  type SendRichMessageInput,
  type SendTextMessageInput,
  type SendVideoMessageInput,
  type SetConversationMutedInput,
  type SetConversationPinnedInput,
  type SetMessageReactionInput,
  type SubmitChoiceResponseInput,
  type UploadGroupAvatarInput,
  type UpdateProfileInput,
  type UploadProfileAvatarInput,
} from "../../shared/account-data"
import { AuthFailure } from "../../shared/auth"
import type { AuthController } from "../auth-controller"
import type { SelectedMessageFileStore } from "../message-files/selected-message-file-store"

export type IpcRegistrar = <T>(channel: string, operation: (input: unknown) => Promise<T>) => void

export function registerAccountDataIpc({
  handle,
  auth,
  selectedMessageFiles,
  getMainWindow,
  onMeetingLaunch,
  readActiveMeetings,
}: {
  handle: IpcRegistrar
  auth: AuthController
  selectedMessageFiles: SelectedMessageFileStore
  getMainWindow: () => BrowserWindow | null
  onMeetingLaunch?: (targetId: string, launch: MeetingLaunch) => void
  readActiveMeetings?: (targetId: string, offset: number) => Promise<unknown>
}) {
  handle(ACCOUNT_DATA_CHANNELS.rtc, async (input) => {
    const request = input as RTCRequestInput
    if (readActiveMeetings && request?.method === "GET" && /^\/rtc\/sessions\/active(?:\?offset=\d+)?$/.test(request.path)) {
      return readActiveMeetings(request.targetId, Number(new URL(request.path, "https://meeting.local").searchParams.get("offset") ?? 0))
    }
    const value = await auth.rtc(request)
    // Remember the same main-process-verified launch that enables the buttons.
    // Local paint then works even if the preferences warmup failed or is slow.
    if (request.path === "/rtc/launch" && request.method === "GET")
      onMeetingLaunch?.(request.targetId, value as MeetingLaunch)
    return value
  })
  handle(ACCOUNT_DATA_CHANNELS.initialize, (input) => auth.initializeAccountData(input as string))
  handle(ACCOUNT_DATA_CHANNELS.leaveRealtime, (input) => auth.leaveRealtime(input as string))
  handle(ACCOUNT_DATA_CHANNELS.getSyncState, (input) => auth.getSyncState(input as string))
  handle(ACCOUNT_DATA_CHANNELS.retryRealtime, (input) => auth.retryRealtime(input as string))
  handle(ACCOUNT_DATA_CHANNELS.refreshAll, (input) => auth.refreshAll(input as string))
  handle(ACCOUNT_DATA_CHANNELS.getProfile, (input) => auth.getProfile(input as string))
  handle(ACCOUNT_DATA_CHANNELS.updateProfile, (input) =>
    auth.updateProfile(input as UpdateProfileInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.uploadProfileAvatar, (input) =>
    auth.uploadProfileAvatar(input as UploadProfileAvatarInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.searchLocal, (input) => auth.searchLocal(input as LocalSearchInput))
  handle(ACCOUNT_DATA_CHANNELS.listConversations, (input) =>
    auth.listConversations(input as ListConversationsInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.openTopicConversation, (input) =>
    auth.openTopicConversation(input as ConversationTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listLocalTopics, (input) =>
    auth.listLocalTopics(input as LocalConversationPageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listLocalAttachments, (input) =>
    auth.listLocalAttachments(input as LocalAttachmentPageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.getLocalMessageContext, (input) =>
    auth.getLocalMessageContext(input as LocalMessageContextInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listLocalMessagesAfter, (input) =>
    auth.listLocalMessagesAfter(input as LocalMessagesAfterInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.refreshGroupProfile, (input) =>
    auth.refreshGroupProfile(input as ConversationTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.getConversationInfo, (input) =>
    auth.getConversationInfo(input as ConversationTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.addGroupMembers, (input) =>
    auth.addGroupMembers(input as AddGroupMembersInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.manageGroup, (input) => auth.manageGroup(input as ManageGroupInput))
  handle(ACCOUNT_DATA_CHANNELS.uploadGroupAvatar, (input) =>
    auth.uploadGroupAvatar(input as UploadGroupAvatarInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listBindableProjects, (input) =>
    auth.listBindableProjects(input as string),
  )
  handle(ACCOUNT_DATA_CHANNELS.listProjects, (input) => auth.listProjects(input as string))
  handle(ACCOUNT_DATA_CHANNELS.createProject, (input) =>
    auth.createProject(input as CreateProjectInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listProjectTasks, (input) =>
    auth.listProjectTasks(input as ListProjectTasksInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.getProjectTask, (input) =>
    auth.getProjectTask(input as ProjectTaskTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.createProjectTask, (input) =>
    auth.createProjectTask(input as CreateProjectTaskInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.updateProjectTask, (input) =>
    auth.updateProjectTask(input as UpdateProjectTaskInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.deleteProjectTask, (input) =>
    auth.deleteProjectTask(input as ProjectTaskTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listProjectMembers, (input) =>
    auth.listProjectMembers(input as ListProjectMembersInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listProjectTaskAssignees, (input) =>
    auth.listProjectTaskAssignees(input as ListProjectMembersInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listProjectTaskActivities, (input) =>
    auth.listProjectTaskActivities(input as ListProjectTaskActivitiesInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.addProjectTaskComment, (input) =>
    auth.addProjectTaskComment(input as AddProjectTaskCommentInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.uploadProjectTaskImage, (input) =>
    auth.uploadProjectTaskImage(input as UploadProjectTaskImageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.readProjectTaskImage, (input) =>
    auth.readProjectTaskImage(input as ReadProjectTaskImageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.bindConversationProject, (input) =>
    auth.bindConversationProject(input as BindConversationProjectInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.archiveTopic, (input) =>
    auth.archiveTopic(input as ConversationTargetInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.markConversationRead, async (input) => {
    const window = getMainWindow()
    // 主动进入可豁免文档焦点误判，但不能豁免原生窗口的后台状态。
    if (
      !window ||
      window.isDestroyed() ||
      !window.isVisible() ||
      window.isMinimized() ||
      !window.isFocused()
    )
      throw new AuthFailure("window_inactive", "窗口尚未就绪，暂不标记已读")
    return auth.markConversationRead(input as MarkConversationReadInput)
  })
  handle(ACCOUNT_DATA_CHANNELS.createGroupConversation, (input) =>
    auth.createGroupConversation(input as CreateGroupConversationInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.setConversationPinned, (input) =>
    auth.setConversationPinned(input as SetConversationPinnedInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.setConversationMuted, (input) =>
    auth.setConversationMuted(input as SetConversationMutedInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.dismissConversation, (input) =>
    auth.dismissConversation(input as DismissConversationInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listMessages, (input) => {
    const value = input as
      | { targetId?: string; conversationId?: string; latestLimit?: number }
      | undefined
    return auth.listMessages(
      value?.targetId ?? "",
      value?.conversationId ?? "",
      value?.latestLimit ?? 50,
    )
  })
  handle(ACCOUNT_DATA_CHANNELS.selectMessageFile, async (input) => {
    const mainWindow = getMainWindow()
    if (!mainWindow) throw new AuthFailure("window_unavailable", "主窗口不可用")
    return selectedMessageFiles.selectFile(typeof input === "string" ? input : "", mainWindow)
  })
  handle(ACCOUNT_DATA_CHANNELS.importMessageFile, async (input) => {
    const value = input as { targetId?: string } | undefined
    await auth.getContacts(value?.targetId ?? "")
    return selectedMessageFiles.importFile(input)
  })
  handle(ACCOUNT_DATA_CHANNELS.releaseMessageFile, async (input) => {
    const value = input as { targetId?: string; token?: string } | undefined
    await auth.getContacts(value?.targetId ?? "")
    await selectedMessageFiles.release(value?.token ?? "", value?.targetId ?? "")
    return null
  })
  handle(ACCOUNT_DATA_CHANNELS.selectMessageMedia, async (input) => {
    const mainWindow = getMainWindow()
    if (!mainWindow) throw new AuthFailure("window_unavailable", "主窗口不可用")
    return selectedMessageFiles.selectMedia(
      input as { targetId?: string; category?: "image" | "video" } | undefined,
      mainWindow,
    )
  })
  handle(ACCOUNT_DATA_CHANNELS.sendFileMessage, async (input) => {
    const value = input as SendFileMessageInput | undefined
    if (!value) throw new AuthFailure("invalid_file_selection", "所选文件已失效，请重新选择")
    const selected = selectedMessageFiles.getFile(value.selectionToken, value.targetId)
    await selectedMessageFiles.assertUnchanged(
      selected,
      "file_changed",
      "所选文件已发生变化，请重新选择",
    )
    const messages = await auth.sendFileMessage(value, {
      ...selected,
      temporary: selected.staged === true,
    })
    selectedMessageFiles.consume(value.selectionToken, value.targetId)
    return messages
  })
  handle(ACCOUNT_DATA_CHANNELS.sendImageMessage, async (input) => {
    const value = input as SendImageMessageInput | undefined
    if (!value) throw new AuthFailure("invalid_image_selection", "所选图片已失效，请重新选择")
    selectedMessageFiles.getMedia(
      value.selectionToken,
      value.targetId,
      "image",
      "invalid_image_selection",
    )
    const staged = await selectedMessageFiles.stageImage(value)
    try {
      const messages = await auth.sendImageMessage(value, staged)
      await selectedMessageFiles.release(value.selectionToken, value.targetId)
      return messages
    } catch (error) {
      await staged.remove()
      throw error
    }
  })
  handle(ACCOUNT_DATA_CHANNELS.sendVideoMessage, async (input) => {
    const value = input as SendVideoMessageInput | undefined
    if (!value) throw new AuthFailure("invalid_video_selection", "所选视频已失效，请重新选择")
    const selected = selectedMessageFiles.getMedia(
      value.selectionToken,
      value.targetId,
      "video",
      "invalid_video_selection",
      value.conversationId,
    )
    if (selected.contentType !== "video/mp4" && selected.contentType !== "video/webm") {
      throw new AuthFailure("invalid_video_selection", "所选视频已失效，请重新选择")
    }
    const contentType = selected.contentType
    return selectedMessageFiles.enqueueVideo(selected, (localFileIdentity) =>
      auth.sendVideoMessage(value, {
        path: selected.path,
        localFileIdentity,
        name: selected.name,
        sizeBytes: selected.sizeBytes,
        contentType,
        temporary: selected.staged === true,
      }),
    )
  })
  handle(ACCOUNT_DATA_CHANNELS.sendTextMessage, (input) =>
    auth.sendTextMessage(input as SendTextMessageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.sendRichMessage, (input) =>
    auth.sendRichMessage(input as SendRichMessageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.retryMessage, (input) =>
    auth.retryMessage(input as RetryMessageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.forwardMessages, (input) =>
    auth.forwardMessages(input as ForwardMessagesInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.createMessageTopic, (input) =>
    auth.createMessageTopic(input as CreateMessageTopicInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.revokeMessage, (input) =>
    auth.revokeMessage(input as RevokeMessageInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.sendConversationStatus, (input) =>
    auth.sendConversationStatus(input as SendConversationStatusInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.setMessageReaction, (input) =>
    auth.setMessageReaction(input as SetMessageReactionInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.submitChoiceResponse, (input) =>
    auth.submitChoiceResponse(input as SubmitChoiceResponseInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.listMessageReactionUsers, (input) =>
    auth.listMessageReactionUsers(input as MessageReactionUsersInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.loadBeforeMessages, (input) => {
    const value = input as
      | {
          targetId?: string
          conversationId?: string
          beforeSeq?: number
          loadedCount?: number
        }
      | undefined
    return auth.loadBeforeMessages(
      value?.targetId ?? "",
      value?.conversationId ?? "",
      value?.beforeSeq ?? 0,
      value?.loadedCount ?? 0,
    )
  })
  handle(ACCOUNT_DATA_CHANNELS.resolveUserNames, (input) =>
    auth.resolveUserNames(input as ResolveUserNamesInput),
  )
  handle(ACCOUNT_DATA_CHANNELS.resolveContact, (input) =>
    auth.resolveContact(input as Parameters<AuthController["resolveContact"]>[0]),
  )
  handle(ACCOUNT_DATA_CHANNELS.getContacts, (input) => auth.getContacts(input as string))
  handle(ACCOUNT_DATA_CHANNELS.getAvatar, (input) => auth.getAvatar(input as AvatarRequest))
  handle(ACCOUNT_DATA_CHANNELS.invalidateAvatar, (input) =>
    auth.invalidateAvatar(input as Omit<AvatarRequest, "theme">),
  )
}
