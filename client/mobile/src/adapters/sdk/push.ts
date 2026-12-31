import type { IntegrationClient } from "./contracts";

/** A retired route is terminal even when the native application transport
 * returns an error envelope without its original HTTP status. */
export async function resolveRTCPushRoute(
  client: Pick<IntegrationClient, "push">,
  token: string,
) {
  try {
    return await client.push.resolve(token);
  } catch (error) {
    if (error && typeof error === "object") {
      const code = "code" in error ? error.code : undefined;
      const status = "status" in error ? Number(error.status) : undefined;
      if (
        [
          "route_not_found",
          "unauthorized",
          "account_mismatch",
          "forbidden",
          "not_found",
        ].includes(String(code)) ||
        (status !== undefined && [401, 403, 404, 410].includes(status))
      )
        return null;
    }
    throw error;
  }
}
