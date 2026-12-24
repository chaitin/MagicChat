import { useEffect, useMemo, useRef, useState } from "react"
import { Modal, View } from "react-native"
import { ContentState } from "@/components/feedback/content-state"
import { AppHeader } from "@/components/navigation/app-header"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { ProjectList } from "@/features/projects/project-list"
import { OfficeView } from "@/features/projects/office-view"
import { buildProjectListSections } from "@/features/projects/project-list-model"
import { XGUIList, XGUIListItem, useXGUITheme } from "@/xgui"
import type { AccountScope } from "@/adapters/sdk/contracts"
import { projectReader, projectDetails, type ProjectsAPI, type ProjectsSnapshot } from "./sdk-projects"
import { sdkAvatarServer } from "@/adapters/sdk/target"

type ProjectScope = AccountScope<ProjectsAPI>

export function useSDKProjects(client: ProjectsAPI) {
  const [view, setView] = useState<ProjectsSnapshot>({ page: null, loading: true, failed: false })
  const reader = useRef<ReturnType<typeof projectReader> | null>(null)
  useEffect(() => {
    const current = projectReader(client, setView)
    reader.current = current
    void current.refresh()
    return () => {
      reader.current = null
      current.close()
    }
  }, [client])
  return { ...view, refresh: () => void reader.current?.refresh(), more: () => void reader.current?.more() }
}

export function ProjectDetail({
  client,
  id,
  onBack,
}: {
  client: ProjectsAPI
  id: string
  onBack: () => void
}) {
  const [value, setValue] = useState<Awaited<ReturnType<typeof projectDetails>> | null>()
  const { colors } = useXGUITheme()
  useEffect(() => {
    const cancel = new AbortController()
    void projectDetails(client, id, cancel.signal).then(
      (row) => {
        if (!cancel.signal.aborted) setValue(row)
      },
      () => {
        if (!cancel.signal.aborted) setValue(null)
      },
    )
    return () => cancel.abort()
  }, [client, id])
  return (
    <Modal visible onRequestClose={onBack}>
      <View style={{ flex: 1, backgroundColor: colors.background0 }}>
        <AppHeader title="项目详情" onBackPress={onBack} />
        {!value ? (
          <ContentState
            loading={value === undefined}
            message={value === undefined ? "正在加载项目" : "项目不可访问，请检查网络和权限。"}
          />
        ) : (
          <KeyboardAwareScreen edges={["bottom"]} contentStyle={{ padding: 16 }}>
            <XGUIList size="large">
              <XGUIListItem
                title={value.name}
                description={value.description || "暂无说明"}
                descriptionNumberOfLines={6}
              />
              <XGUIListItem separator title="项目类型" value={value.isPersonal ? "个人项目" : "协作项目"} />
              <XGUIListItem separator title="项目成员" value={String(value.members)} />
              <XGUIListItem separator title="关联群聊" value={String(value.groups)} />
              <XGUIListItem separator title="已完成任务 / 总任务" value={value.done + " / " + value.tasks} />
            </XGUIList>
          </KeyboardAwareScreen>
        )}
      </View>
    </Modal>
  )
}

export function SDKOffice({ session, onClose }: { session: ProjectScope; onClose: () => void }) {
  const [listing, setListing] = useState(false)
  const { colors } = useXGUITheme()
  const back = () => (listing ? setListing(false) : onClose())
  return (
    <Modal visible onRequestClose={back}>
      <View style={{ flex: 1, backgroundColor: colors.background0 }}>
        <AppHeader title={listing ? "项目" : "办公"} onBackPress={back} />
        {listing ? (
          <Projects session={session} />
        ) : (
          <OfficeView projectsOnly onEntry={() => setListing(true)} />
        )}
      </View>
    </Modal>
  )
}

export function Projects({ session: { client, account } }: { session: ProjectScope }) {
  const { page, failed, loading, more, refresh } = useSDKProjects(client)
  const [server] = useState(() => sdkAvatarServer(account))
  const [id, setId] = useState("")
  const sections = useMemo(
    () =>
      buildProjectListSections({
        keyword: "",
        personalProject: page?.personalProject ?? null,
        projects: page?.projects ?? [],
      }),
    [page],
  )
  if (!page && loading) return <ContentState loading message="正在加载项目" />
  return (
    <>
      <ProjectList
        server={server}
        currentUser={{
          ...account.user,
          email: "",
          phone: "",
          createdAt: "",
          status: "active",
          lastOnlineAt: null,
        }}
        sections={sections}
        hasKeyword={false}
        hasMore={!!page?.nextCursor}
        isLoadingMore={loading}
        isRefreshing={loading}
        errorMessage={failed ? "读取项目失败，请下拉刷新。" : undefined}
        onLoadMore={more}
        onRefresh={refresh}
        onOpen={(row) => setId(row.id)}
      />
      {id ? <ProjectDetail client={client} id={id} onBack={() => setId("")} /> : null}
    </>
  )
}
