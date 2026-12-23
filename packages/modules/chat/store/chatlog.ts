import { isPrivateRoom, roomOf } from '../../../../src/core/bot/room.ts'

import type { MessageLog } from '../../../../src/core/store/messages.ts'
import { redact } from '../../../../src/core/support/log/redact.ts'
import { parseMemoryCommand } from '../../../../src/chat/memory-text.ts'
import { cleanOutboundText } from '../../../../src/chat/reply/index.ts'
import { simulationStore } from '../context/context.ts'
import { chatImageRefs } from '../context/context.ts'

type LogAccount = { platform: string; botId: string; selfId?: string }
function matchesAccount(account?: LogAccount) {
  if (!account) return undefined
  return (row) => {
    const room = roomOf(row.chatId)
    return (
      room &&
      room.platform === account.platform &&
      room.botId === account.botId &&
      (!account.selfId || !row.selfId || row.selfId === account.selfId)
    )
  }
}

export interface LogChatOptions {
  via?: string

  at?: number

  deliveryChanged?: boolean
  interaction?: unknown[]
  originId?: string
  proactive?: string
  images?: unknown[]
  mid?: string
}

export interface NoteProactiveOptions {
  proactiveCause?: string
}

export interface ChatLogDeps {
  logIdentity?: (includeName?: boolean) => {
    selfId?: string
    personaId?: string
    personaName?: string
  }
  getConfig: () => any
  log: any
  hooks?: any

  saidElsewhere: Map<string, Array<{ at: number; text: string }>>

  proactiveLogAt: Map<string, number>
  isBeforeMemoryReset: (chatId: string, uid?: string, at?: number) => boolean
  forgottenAt?: (row: Record<string, any>) => number
  openLog: () => Promise<MessageLog>
  snapshot: () => MessageLog | undefined
  chatMemoryCutoff: (chatId: string, uid?: string) => number
  cleaningFor: (chatId: string) => any
}

export function createChatLog(deps: ChatLogDeps) {
  const {
    getConfig,
    log,
    hooks,
    saidElsewhere,
    proactiveLogAt,
    isBeforeMemoryReset,
    openLog,
    chatMemoryCutoff,
    cleaningFor,
  } = deps
  let revision = 0
  const deliveries = new Map<string, Record<string, any>>()
  const deliveryKey = (room: string, identity = deps.logIdentity?.()) =>
    JSON.stringify([room, identity?.selfId || '', identity?.personaId || ''])
  function deliveryCorrection(room: string) {
    const key = deliveryKey(room)
    const row = deliveries.get(key)
    if (!row || Date.now() - row.t > 30 * 60_000) return
    const [visible] = visibleRows([row])
    if (visible?.text)
      return {
        text: visible.text,
        acknowledge() {
          if (deliveries.get(key) === row) deliveries.delete(key)
        },
      }
  }

  async function logChat(
    chatId: string,
    who: string,
    text: string,
    uid = '',
    {
      via,
      at,
      interaction,
      originId,
      proactive,
      images,
      mid,
      deliveryChanged,
    }: LogChatOptions = {},
  ) {
    if (simulationStore.getStore() || isBeforeMemoryReset(String(chatId), uid, at ?? Date.now()))
      return false

    if (getConfig().debug) {
      log.info(
        `[调试] ${who}${uid ? '（' + uid + '）' : ''} → ${chatId}：${String(text || '').slice(0, 300)}`,
      )
      return
    }
    try {
      if (who === 'bot' && via) {
        text = cleanOutboundText(text, cleaningFor(chatId))
        if (!text.trim()) return false
      }
      const timestamp =
        Number(at) > 0 &&
        Number.isFinite(Number(at)) &&
        Number.isFinite(new Date(Number(at)).getTime())
          ? Number(at)
          : Date.now()
      const d = new Date(timestamp)
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const forgotten =
        isPrivateRoom(chatId) &&
        getConfig().memory?.enabled &&
        getConfig().memory?.instantCommands !== false &&
        parseMemoryCommand(text)?.action === 'forget'
      const pics = chatImageRefs(images)
      const row = {
        t: timestamp,
        chatId,
        who,
        ...deps.logIdentity?.(who === 'bot'),
        ...(uid ? { uid: String(uid) } : {}),
        text: redact(String(text).slice(0, 500)),
        ...(mid ? { mid: String(mid) } : {}),
        ...(pics.length ? { images: pics } : {}),
        ...(via ? { via } : {}),
        ...(proactive ? { proactive } : {}),
        ...(interaction?.length ? { interaction: [...new Set(interaction.map(String))] } : {}),
        ...(forgotten ? { forgottenAt: Date.now() } : {}),
      }
      await (await openLog()).append(day, row)
      revision++
      if (deliveryChanged && who === 'bot' && (!uid || uid === row.selfId) && !forgotten) {
        const key = deliveryKey(chatId, row)
        deliveries.delete(key)
        deliveries.set(key, row)
        if (deliveries.size > 2048) deliveries.delete(deliveries.keys().next().value)
      }
      try {
        hooks?.journal?.({ ...row, ...(originId ? { originId } : {}) })
      } catch (error) {
        log.warn('流水通知失败：', error.message)
      }
      return true
    } catch (error) {
      log.warn('写入聊天流水失败：', error.message)
      return false
    }
  }

  async function noteSaid(chatId: string, text: string) {
    const key = deliveryKey(chatId)
    await logChat(chatId, 'bot', text)
    saidElsewhere.set(
      key,
      [
        ...(saidElsewhere.get(key) || []),
        { at: Date.now(), text: String(text).slice(0, 300) },
      ].slice(-5),
    )
  }

  async function noteProactive(chatId: string, message: any, opts: NoteProactiveOptions = {}) {
    const said = (Array.isArray(message) ? message : [])
      .map((s) => {
        const type = s && s.type
        if (type === 'text') return String(s.attrs?.content ?? s.data?.text ?? '')
        if (type === 'image') return '[图片]'
        if (type === 'file') return '[文件]'
        if (type === 'voice' || type === 'record') return '[语音]'
        return ''
      })
      .filter(Boolean)
      .join(' ')
      .trim()
    if (!said) return

    const key = deliveryKey(chatId)
    await logChat(chatId, 'bot', said, '', {
      proactive: String(opts.proactiveCause || 'proactive'),
    })
    saidElsewhere.set(
      key,
      [...(saidElsewhere.get(key) || []), { at: Date.now(), text: said.slice(0, 300) }].slice(
        -5,
      ),
    )
  }

  function chatLogDays(account?: LogAccount) {
    return deps.snapshot()?.snapshotDays(matchesAccount(account)) ?? []
  }

  async function ensureChatLog() {
    try {
      await openLog()
      return true
    } catch {
      return false
    }
  }

  async function deleteChatLog(day: string, account?: LogAccount) {
    await (await openLog()).remove(day, matchesAccount(account))
    deliveries.clear()
    revision++
  }

  let warnedHiddenHistory = false
  function visibleRows(rows: Record<string, any>[]) {
    if (!rows.length) return []
    try {
      const visible = rows.map((row) => {
        const cutoff = chatMemoryCutoff(String(row.chatId || ''), row.uid)
        const hiddenAt =
          row.forgottenAt || ((Number(row.t) || 0) <= cutoff && cutoff) || deps.forgottenAt?.(row)
        return hiddenAt ? { ...row, text: '', forgottenAt: hiddenAt } : row
      })
      warnedHiddenHistory = false
      return visible
    } catch (error) {
      if (!warnedHiddenHistory) log.warn('无法确认聊天流水可见性，已隐藏历史：', error.message)
      warnedHiddenHistory = true
      return []
    }
  }
  function chatLogOf(day: string, account?: LogAccount) {
    const rows = deps.snapshot()?.snapshot(day) ?? []
    return visibleRows(account ? rows.filter(matchesAccount(account)) : rows)
  }
  async function readChatLog(day: string, account?: LogAccount) {
    const rows = await (await openLog()).read(day)
    return visibleRows(account ? rows.filter(matchesAccount(account)) : rows)
  }

  const proactiveQueried = new Set<string>()
  function proactiveFromChatLog(chatId: string) {
    const identity = deps.logIdentity?.()
    const key = deliveryKey(chatId, identity)
    if (proactiveQueried.has(key)) return []
    proactiveQueried.add(key)
    const since = Math.max(Date.now() - 24 * 3600_000, proactiveLogAt.get(key) || 0)
    const days = [0, 1].map((n) => {
      const d = new Date(Date.now() - n * 86400_000)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    })
    const rows = [...new Set(days)]
      .flatMap((day) => chatLogOf(day))
      .filter(
        (r) =>
          r &&
          r.chatId === chatId &&
          (!identity || (r.selfId === identity.selfId && r.personaId === identity.personaId)) &&
          r.who === 'bot' &&
          r.proactive &&
          !r.forgottenAt &&
          Number(r.t) > since,
      )
      .sort((a, b) => Number(a.t) - Number(b.t))
      .slice(-5)
    if (!rows.length) return []
    proactiveLogAt.set(key, Number(rows[rows.length - 1].t))
    return rows.map((r) => ({ at: Number(r.t), text: String(r.text || '') }))
  }

  return {
    logChat,
    deliveryCorrection,
    deliveryKey,
    clearProactive(room: string) {
      for (const key of saidElsewhere.keys()) {
        if (JSON.parse(key)[0] === room) saidElsewhere.delete(key)
      }
    },
    readChatLog,
    ensureChatLog,
    noteSaid,
    noteProactive,
    chatLogDays,
    deleteChatLog,
    chatLogOf,
    proactiveFromChatLog,
    bumpRevision: () => {
      deliveries.clear()
      revision++
    },
    revision: () => revision,
  }
}
