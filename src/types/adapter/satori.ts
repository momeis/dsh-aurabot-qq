import type { User } from './bot.ts'
import type { Element } from '../core/element.ts'

// Satori v1 message-created。适配器可以省略由框架按当前连接补齐的登录信息和序号。
export interface SatoriMessageInput {
  type: 'message-created'
  id?: string | number
  sn?: number
  timestamp?: number
  login?: { sn?: number; platform?: string; user?: { id: string } }
  channel: { id: string; type: 0 | 1; name?: string }
  guild?: { id: string; name?: string }
  user: User & { is_bot?: boolean }
  member?: { nick?: string; roles?: string[]; joined_at?: number }
  message: { id?: string; content?: string; created_at?: number }
}

// 本地路由和平台回执不塞进 Satori 的消息正文。
export interface AdapterMessageContext {
  scope?: 'group' | 'channel'
  raw?: unknown
  replyTo?: string
  userName?: string
  text?: string
  elements?: Element[]
}
