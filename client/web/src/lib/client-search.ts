import type {
  ClientConversation,
  ClientMessageSearchResult,
  ContactApp,
  ContactGroup,
  ContactUser,
  SearchClientMessagesInput,
} from "@/lib/client-data-api"
import { searchClientMessages } from "@/lib/client-data-api"
import {
  createLocalSearchService,
  type ConversationSearchResult,
  type DirectorySearchItem,
  type LocalSearchScope,
} from "@/lib/local-search"

export type ClientSearchScope =
  "all" | "directory" | "conversation" | "messages"

export type ClientSearchRequest = {
  keyword: string
  scope: ClientSearchScope
}

export type ClientSearchResults = {
  conversations: ConversationSearchResult[]
  directory: DirectorySearchItem[]
  messages: ClientMessageSearchResult[]
}

export type ClientSearchOptions = {
  signal?: AbortSignal
}

export type MessageSearchProvider = (
  input: SearchClientMessagesInput
) => Promise<ClientMessageSearchResult[]>

export type ClientSearchService = {
  searchLocal: (request: ClientSearchRequest) => ClientSearchResults
  search: (
    request: ClientSearchRequest,
    options?: ClientSearchOptions
  ) => Promise<ClientSearchResults>
}

export function createClientSearchService({
  apps,
  contacts,
  conversations,
  currentUserId,
  groups,
  messageSearch = searchClientMessages,
}: {
  apps: ContactApp[]
  contacts: ContactUser[]
  conversations: ClientConversation[]
  currentUserId: string
  groups: ContactGroup[]
  messageSearch?: MessageSearchProvider
}): ClientSearchService {
  const localSearch = createLocalSearchService({
    apps,
    contacts,
    conversations,
    currentUserId,
    groups,
  })

  function searchLocal({ keyword, scope }: ClientSearchRequest) {
    if (!keyword.trim() || scope === "messages")
      return createEmptyClientSearchResults()
    return {
      ...localSearch.search({
        keyword: keyword.trim(),
        scope: getLocalScope(scope),
      }),
      messages: [],
    }
  }

  return {
    searchLocal,
    async search({ keyword, scope }, options = {}) {
      const normalizedKeyword = keyword.trim()
      const localResults = searchLocal({ keyword, scope })
      const shouldSearchMessages =
        (scope === "all" || scope === "messages") &&
        Array.from(normalizedKeyword).length >= 2
      const messages = shouldSearchMessages
        ? await messageSearch({
            keyword: normalizedKeyword,
            signal: options.signal,
          })
        : []

      return { ...localResults, messages }
    },
  }
}

function getLocalScope(scope: ClientSearchScope): LocalSearchScope {
  if (scope === "directory" || scope === "conversation") {
    return scope
  }
  return "all"
}

function createEmptyClientSearchResults(): ClientSearchResults {
  return {
    conversations: [],
    directory: [],
    messages: [],
  }
}
