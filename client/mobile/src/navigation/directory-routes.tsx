import { Redirect, useFocusEffect, useLocalSearchParams, useRouter, type Href } from "expo-router"
import { useCallback } from "react"
import { ContactsView } from "@/features/contacts/contacts-view"
import { DirectoryCategoryView } from "@/features/contacts/directory-category-view"
import { isDirectoryCategory, type DirectoryItem } from "@/features/contacts/contact-directory-model"
import { PresenceWatch } from "@/features/contacts/live-presence"
import { buildEntityDetailHref } from "@/navigation/entity-details"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { useOpenConversation } from "./conversation-routes"
import { useDirectory } from "@/features/contacts/directory/directory-browser"
import { SDKDirectory } from "@/features/contacts/directory/directory-screen"

export function SDKContacts({
  session,
  categoryPage = false,
}: {
  session: SDKSession
  categoryPage?: boolean
}) {
  const router = useRouter()
  const { category } = useLocalSearchParams<{ category?: string }>()
  const { contacts, errorMessage, loading, pulling, refresh } = useDirectory(
    session.client.contacts,
    true,
    categoryPage ? "browse" : "home",
  )
  useFocusEffect(
    useCallback(() => {
      if (!categoryPage) refresh("enter")
    }, [categoryPage, refresh]),
  )
  const props = {
    contacts: contacts ?? { users: [], apps: [], groups: [] },
    currentUserId: session.account.userId,
    errorMessage,
    showPresence: false,
    server: sdkAvatarServer(session.account),
    onItemPress: (item: DirectoryItem) =>
      router.push(buildEntityDetailHref({ type: item.type, id: item.value.id })),
  }
  return (
    <PresenceWatch.Provider value={session.client.presence.watch}>
      {categoryPage ? (
        <DirectoryCategoryView
          {...props}
          category={category && isDirectoryCategory(category) ? category : null}
          onBack={() => (router.canGoBack() ? router.back() : router.replace("/contacts"))}
        />
      ) : (
        <ContactsView
          {...props}
          loading={loading}
          refreshing={pulling}
          onRefresh={() => refresh()}
          onEntryPress={(value) =>
            router.push({ pathname: "/(app)/contacts/[category]", params: { category: value } } as Href)
          }
          onSearchPress={() => router.push("/search")}
        />
      )}
    </PresenceWatch.Provider>
  )
}

export function SDKCreateGroup({ session }: { session: SDKSession }) {
  const router = useRouter()
  const { initialUserIds } = useLocalSearchParams<{ initialUserIds?: string }>()
  const open = useOpenConversation(session, true)
  return (
    <SDKDirectory
      inline
      initialSelectedUserIds={
        typeof initialUserIds === "string" ? initialUserIds.split(",").filter(Boolean) : []
      }
      creating
      session={session}
      onClose={() => (router.canGoBack() ? router.back() : router.replace("/messages"))}
      onConversation={open}
    />
  )
}

export function SDKDirectoryRoute({
  session,
  page,
}: {
  session: SDKSession
  page: "entity" | "invite" | "edit"
}) {
  const router = useRouter()
  const { entityId, entityType, conversationId, field } = useLocalSearchParams()
  const open = useOpenConversation(session)
  const close = useCallback(
    () => (router.canGoBack() ? router.back() : router.replace("/contacts")),
    [router],
  )
  if (
    page === "entity" &&
    typeof entityId === "string" &&
    entityId &&
    (entityType === "user" || entityType === "app" || entityType === "group")
  ) {
    return (
      <SDKDirectory
        key={entityType + ":" + entityId}
        inline
        session={session}
        entity={{ id: entityId, type: entityType }}
        onClose={close}
        onConversation={open}
      />
    )
  }
  const startAt =
    page === "invite"
      ? "invite"
      : page === "edit" && (field === "name" || field === "announcement")
        ? field
        : null
  if (!startAt || !conversationId || typeof conversationId !== "string") return <Redirect href="/contacts" />
  return (
    <SDKDirectory
      key={conversationId + ":" + startAt}
      inline
      session={session}
      groupId={conversationId}
      startAt={startAt}
      onClose={close}
      onConversation={open}
    />
  )
}
