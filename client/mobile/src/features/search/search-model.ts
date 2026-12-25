import type {
  ClientContacts,
  ClientConversation,
  ContactApp,
  ContactGroup,
  ContactUser,
} from "@/core/models"
import {
  formatContactPhone,
  getContactDisplayName,
} from "@/domain/contacts/contact-display"

export type GlobalSearchResult =
  | {
      conversation: ClientConversation
      message: { id: string; summary: string }
      key: string
      type: "message"
    }
  | {
      contact: ContactApp | ContactGroup | ContactUser
      key: string
      type: "contact"
    }

export function searchContacts(contacts: ClientContacts | null, keyword: string): GlobalSearchResult[] {
  const normalizedKeyword = normalize(keyword)
  if (!contacts || !normalizedKeyword) return []

  return [...contacts.users, ...contacts.apps, ...contacts.groups]
    .filter((contact) =>
      matches(getContactSearchValues(contact), normalizedKeyword)
    )
    .map((contact) => ({
      contact,
      key: `contact:${contact.type}:${contact.id}`,
      type: "contact",
    }))
}

function getContactSearchValues(
  contact: ContactApp | ContactGroup | ContactUser
) {
  if (contact.type === "user") {
    return [
      contact.name,
      contact.nickname,
      getContactDisplayName(contact),
      contact.email,
      contact.phone,
      formatContactPhone(contact.phone),
    ]
  }

  if (contact.type === "app") {
    return [contact.name, contact.description]
  }

  return [contact.name]
}

function matches(values: string[], keyword: string) {
  return values.some((value) => normalize(value).includes(keyword))
}

function normalize(value: string) {
  return value.trim().toLocaleLowerCase()
}
