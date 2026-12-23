import type { MemoryItem, MemoryState } from '../../../../src/types/memory.ts'
import { isCurrent, saidTime } from './query/query.ts'
import { memoryLayerOf } from './layers.ts'

const DAY = 86400_000
const DEFAULT_COOLDOWN_MINUTES = 360
const DEFAULT_MAX_PER_DAY = 2
const DEFAULT_MIN_AGE_DAYS = 3
const DEFAULT_MIN_SCORE = 0.35

const numberInRange = (value: unknown, fallback: number, lo: number, hi: number) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback
}

const localDayKey = (at: number) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`
}

const resolveDayKey = (fn: unknown, at: number) => {
  if (typeof fn === 'function') {
    try {
      return String(fn(new Date(at)))
    } catch {
      // fall back to the local calendar day below
    }
  }
  return localDayKey(at)
}

export interface AmbientPickOptions {
  chat?: { chatId?: string; kind?: string }
  state?: MemoryState
  q?: unknown
  prevText?: unknown
  now?: number
  cfg?: Record<string, any>
  about?: any
  onlyAbout?: any
  requireAbout?: boolean
  ownerPrivate?: boolean
  recall?: (query: string, options?: Record<string, any>) => any[]
  recallLog?: any[]
  chatTail?: (chatId: string, state?: MemoryState) => any[]
  rememberedItem?: (item: MemoryItem, state: MemoryState) => boolean
  dayKey?: (at?: Date) => string
  log?: { debug?: (...args: any[]) => void }
}

export function shouldAmbient(
  chat: { chatId?: string; kind?: string } | null | undefined,
  state: MemoryState | null | undefined,
  now = Date.now(),
  cfg: Record<string, any> = {},
  dayKey?: ((at?: Date) => string) | { dayKey?: (at?: Date) => string },
) {
  const chatId = String(chat?.chatId || '')
  if (!chatId || !['private', 'group'].includes(String(chat?.kind || ''))) return false
  if (cfg.enabled !== true || cfg.ambientRecall !== true || cfg.recallMode === 'trigger') return false

  const cooldownMinutes = numberInRange(
    cfg.ambientCooldownMinutes,
    DEFAULT_COOLDOWN_MINUTES,
    0,
    1440,
  )
  const maxPerDay = Math.round(
    numberInRange(cfg.ambientMaxPerDay, DEFAULT_MAX_PER_DAY, 0, 10),
  )
  if (maxPerDay <= 0) return false

  const record = state?.ambient?.[chatId]
  const at = Number(record?.at) || 0
  if (now - at < cooldownMinutes * 60_000) return false

  const dayFn = typeof dayKey === 'function' ? dayKey : dayKey?.dayKey
  const today = resolveDayKey(dayFn, now)
  const used = record?.day === today ? Number(record.count) || 0 : 0
  return used < maxPerDay
}

const hash = (text: string) => {
  let value = 2166136261
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i)
    value = Math.imul(value, 16777619)
  }
  return value >>> 0
}

const recallLogIds = (recallLog: any[]) => {
  const ids = new Set<string>()
  for (const row of Array.isArray(recallLog) ? recallLog.slice(0, 12) : []) {
    for (const value of Array.isArray(row?.shown) ? row.shown : []) {
      const id = value && typeof value === 'object' ? value.id : value
      if (id !== undefined && id !== null) ids.add(String(id))
    }
    for (const value of Array.isArray(row?.hits) ? row.hits : []) {
      const id = value && typeof value === 'object' ? value.id : value
      if (id !== undefined && id !== null) ids.add(String(id))
    }
  }
  return ids
}

export function ambientPick(options: AmbientPickOptions = {}) {
  const {
    chat,
    state = { items: [] },
    q = '',
    prevText = '',
    now = Date.now(),
    cfg = {},
    about,
    onlyAbout,
    requireAbout,
    ownerPrivate = false,
    recall,
    recallLog = [],
    chatTail,
    rememberedItem,
    dayKey,
    log,
  } = options
  const chatId = String(chat?.chatId || '')
  if (!chatId || typeof recall !== 'function') return null

  let tail: any[] = []
  try {
    tail = typeof chatTail === 'function' ? chatTail(chatId, state) || [] : []
  } catch (error) {
    log?.debug?.('环境记忆读取聊天尾部失败，跳过：', error?.message)
  }
  const ambientQuery = [
    String(q || ''),
    String(prevText || ''),
    ...tail.slice(-3).map((line) => String(line?.text || '')),
  ]
    .join(' ')
    .slice(-240)
  if (!ambientQuery.trim()) return null

  const recentIds = recallLogIds(recallLog)
  let hits: any[] = []
  try {
    hits =
      recall(ambientQuery, {
        about,
        onlyAbout,
        requireAbout,
        where: chatId,
        shown: false,
        groupChatId: chat?.kind === 'group' ? chatId : '',
        includeGroup: ownerPrivate,
        limit: 6,
        excludeCold: true,
      }) || []
  } catch (error) {
    log?.debug?.('环境记忆召回失败，跳过：', error?.message)
    return null
  }

  const ambientId = String(state.ambient?.[chatId]?.id || '')
  const minAgeDays = Math.round(
    numberInRange(cfg.ambientMinAgeDays, DEFAULT_MIN_AGE_DAYS, 0, 365),
  )
  const minScore = numberInRange(cfg.ambientMinScore, DEFAULT_MIN_SCORE, 0, 1)
  const today = resolveDayKey(dayKey, now)
  const candidates = hits.filter((hit) => {
    const item = hit?.it
    if (!item) return false
    if (item.archivedAt) return false
    if (typeof rememberedItem === 'function' && !rememberedItem(item, state)) return false
    if (!isCurrent(item, now)) return false
    if (memoryLayerOf(item, now, cfg) === 'cold') return false
    const said = Number(saidTime(item)) || 0
    if (!said || now - said < minAgeDays * DAY) return false
    if (recentIds.has(String(item.id))) return false
    if (ambientId && String(item.id) === ambientId) return false
    return Number(hit.score) >= minScore
  })

  candidates.sort((a, b) => {
    const aLast = Number(a.it.lastHit) || 0
    const bLast = Number(b.it.lastHit) || 0
    if (aLast !== bLast) return aLast - bLast
    const aHash = hash(`${chatId}|${today}|${a.it.id}`)
    const bHash = hash(`${chatId}|${today}|${b.it.id}`)
    return aHash - bHash || (String(a.it.id) < String(b.it.id) ? -1 : 1)
  })
  return candidates[0] || null
}

export function markAmbient({
  chat,
  id,
  now = Date.now(),
  state,
  load,
  save,
  dayKey,
  log,
}: {
  chat?: { chatId?: string }
  id?: unknown
  now?: number
  state?: MemoryState
  load?: () => MemoryState
  save?: (state: MemoryState) => void
  dayKey?: (at?: Date) => string
  log?: { debug?: (...args: any[]) => void }
} = {}) {
  const chatId = String(chat?.chatId || '')
  if (!chatId || id === undefined || id === null) return null
  try {
    const current = (typeof load === 'function' ? load() : state) || ({ items: [] } as MemoryState)
    const day = resolveDayKey(dayKey, now)
    const ambient =
      current.ambient && typeof current.ambient === 'object' ? current.ambient : {}
    const previous = ambient[chatId]
    const count =
      previous && previous.day === day ? (Number(previous.count) || 0) + 1 : 1
    const record = { id: String(id), at: now, day, count }
    current.ambient = { ...ambient, [chatId]: record }
    if (typeof save === 'function') save(current)
    return record
  } catch (error) {
    log?.debug?.('环境记忆记录失败，跳过：', error?.message)
    return null
  }
}
