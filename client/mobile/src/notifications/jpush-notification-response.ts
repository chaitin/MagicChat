export type JPushNotificationResponse = {
  data: {
    event:
      "message.created" | "rtc.invitation.created" | "rtc.invitation.cancelled"
    grant_id: string
    route_token: string
  }
  date: number
  identifier: string
}

export type NativeJPushNotificationResponse = {
  date?: unknown
  event?: unknown
  grantId?: unknown
  identifier?: unknown
  routeToken?: unknown
}

export function normalizeJPushNotificationResponse(
  value: NativeJPushNotificationResponse | null,
): JPushNotificationResponse | null {
  if (
    !value ||
    ![
      "message.created",
      "rtc.invitation.created",
      "rtc.invitation.cancelled",
    ].includes(String(value.event)) ||
    typeof value.grantId !== "string" ||
    !value.grantId.trim() ||
    typeof value.routeToken !== "string" ||
    value.routeToken.trim().length < 32 ||
    typeof value.date !== "number" ||
    !Number.isFinite(value.date)
  ) {
    return null
  }
  return {
    data: {
      event: value.event as JPushNotificationResponse["data"]["event"],
      grant_id: value.grantId.trim(),
      route_token: value.routeToken.trim(),
    },
    date: value.date,
    identifier:
      typeof value.identifier === "string" ? value.identifier.trim() : "",
  }
}
