import type { TargetType } from './target.ts'

export const messageFeedLimit = 500

export interface FeedAttachment {
  kind: 'image' | 'audio' | 'video'
  id: string
}

export interface FeedMessage {
  seq: number
  time: number
  platform: string
  botId: string
  selfId: string
  type: TargetType
  room: string
  name: string
  sender: string
  userId: string
  outgoing: boolean
  text: string
  parts?: (string | FeedAttachment)[]
}
