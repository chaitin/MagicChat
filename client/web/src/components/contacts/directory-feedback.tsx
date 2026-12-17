import { useOptionalClientData } from "@/lib/client-data-context"

export function useDirectoryFeedback() {
  const data = useOptionalClientData()
  if (!data) return null
  if (data.contactsLoading || data.contactsRefreshing) {
    return (
      <div
        role="status"
        className="p-2 text-center text-sm text-muted-foreground"
      >
        正在加载通讯录…
      </div>
    )
  }
  if (!data.contactsError) return null
  const hasRows =
    data.contacts.length || data.contactApps.length || data.contactGroups.length
  return (
    <div role="alert" className="p-2 text-center text-sm text-muted-foreground">
      {hasRows ? "通讯录未能完整更新，部分结果可能已过期" : "加载通讯录失败"}
      <button
        type="button"
        className="ml-2 underline"
        onClick={() => void data.refreshContacts().catch(() => undefined)}
      >
        重试
      </button>
    </div>
  )
}
