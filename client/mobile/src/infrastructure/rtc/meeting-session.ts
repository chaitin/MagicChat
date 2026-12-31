import type { IntegrationClient } from "@/adapters/sdk/contracts";
import type { RTCTransport } from "@/adapters/sdk/meetings";

/** Platform adapter: meeting credentials, PKCE, routing and pending operations
 * live in the Rust core. The page receives only public state. */
export function createMeetingSession(
  sdk: Promise<IntegrationClient>,
  deviceID: string,
  ringDeviceID: () => Promise<string>,
) {
  let origin = "";
  let closed = false;
  let stop: (() => void) | undefined;
  const ready = sdk.then(async (client) => {
    if (closed) throw new Error("closed");
    stop = client.subscribe((event) => {
      if (event.name === "meeting.session") origin = event.data.origin;
    });
    await client.meetings.configureNative({
      deviceId: deviceID,
      ringDeviceId: await ringDeviceID(),
    });
    return client;
  });
  const request: RTCTransport = async (path, method = "GET", body, key) => {
    if (closed) throw new Error("closed");
    return (await ready).meetings.request(path, method, body, key);
  };
  Object.defineProperty(request, "coreOwnedWrites", { value: true });
  return {
    ready,
    get origin() {
      return origin;
    },
    request,
    async close() {
      // A service rebinding closes the meeting session, but retains the
      // immutable account SDK for the next explicit connection.
      const client = await ready;
      await client.meetings.close();
      origin = "";
    },
    dispose() {
      closed = true;
      stop?.();
      void ready.then((client) => client.meetings.close()).catch(() => {});
    },
  };
}
