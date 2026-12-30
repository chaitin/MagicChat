import type { IntegrationClient } from '../../../../integrations/typescript/integrations'
import type { MeetingLaunchRequest } from '../../../../shared/meeting-page'
export function testSDK(request: MeetingLaunchRequest): IntegrationClient {
  const listeners = new Set<(event: unknown) => void>()
  const refresh = async () => {
    const meetings = await request('/rtc/launch')
    for (const listener of listeners) listener({ name: 'integrations.changed', data: { meetings } })
  }
  return {
    subscribe: (listener: (event: unknown) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    modules: { watch: refresh, setForeground: refresh },
    meetings: { open: async ({path = '/',params}: {path?: string;params?: Record<string,string>}) => {
      const launch = await request<{url:string}>('/rtc/launch')
      const url = new URL(path, launch.url)
      if (params) url.search = new URLSearchParams(params).toString()
      return { url: url.href }
    } },
  } as unknown as IntegrationClient
}
