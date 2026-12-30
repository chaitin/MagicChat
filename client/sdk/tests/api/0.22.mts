import {
  createPreferences,
  readConfirmedBody,
  readMessageBody,
  type Client,
  type PreferenceBackend,
  type SpeechAPI,
} from '@magicchat/client-sdk'
import { createDesktopPreferences } from '@magicchat/client-sdk/desktop'
import { createWebPreferences } from '@magicchat/client-sdk/web'

declare const client: Client, host: PreferenceBackend
const speech: SpeechAPI = client.speech
if (speech.available) {
  const stream = speech.create({ onTranscript: (text) => text.trim() })
  await stream.connect()
  stream.sendAudio(new ArrayBuffer(320))
  stream.commit()
  stream.close()
}
const body = readMessageBody({ type: 'entity_card', entity_id: 'a', entity_type: 'user' })
if (body?.type === 'entity_card') body.entityId.toLowerCase()
const item = readConfirmedBody({})
if (item?.type === 'forward_bundle') item.items[0].senderName.trim()
await createPreferences(host).account('a').set('ui', { enabled: true })
await createDesktopPreferences('/private').server('one').get('view')
await createWebPreferences().app.remove('view')
