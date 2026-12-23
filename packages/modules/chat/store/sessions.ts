import { createHash } from 'node:crypto'
import { privacyScope } from '../../../../src/chat/memory-sharing.ts'
import { combineBatch, type Batch, type RejectionRecord } from '../session/rejection.ts'
import { sessionKey } from '../context/context.ts'
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  isPrivateRoom,
  isSharedRoom,
  roomKey,
  scopeOfRoom,
  userOf,
} from '../../../../src/core/bot/room.ts'
import { dataDir, ensureDir, writeJson } from '../../../../src/core/store/index.ts'
import { retryFileBusy } from '../../../../src/core/store/atomic.ts'
import { acquireStoreLock } from '../../../../src/core/store/sqlite-lock.ts'
import { dataOwner, personaDataRoots, personaNow } from '../../../../src/persona/personas.ts'
import { rememberSessions, type HarnessBinding } from '../session/ownership.ts'

export interface CreateSessionStoreOptions {
  getConfig: () => Record<string, any>
  scope?: { platform: string; botId: string }
}

interface SessionMap {
  chats: Record<string, any>
  bindings?: Record<string, HarnessBinding>
  memoryCutoffs?: Record<string, number>
  accountRooms?: boolean
  rejected?: Record<string, RejectionRecord>
  archiveAccounts?: Record<string, string>
}

function readMap(file: string): SessionMap {
  let text: string
  try {
    text = retryFileBusy(() => readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return { chats: {} }
    throw error
  }
  const state = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (!state?.chats || typeof state.chats !== 'object' || Array.isArray(state.chats))
    throw Error('会话映射格式不正确：' + file)
  return state
}

function importSessions(cfg, file: string, state: SessionMap) {
  const seen = new Map<string, number>()
  const merge = (source: SessionMap, id: string, modified: number) => {
    for (const [key, binding] of Object.entries(source.bindings || {}))
      (state.bindings ??= {})[key] ??= binding
    for (const [chatId, entry] of Object.entries(source.chats)) {
      rememberSessions(state, chatId, entry)
      const at = Number(entry.updatedAt || entry.createdAt) || modified
      if ((seen.get(chatId) ?? -1) >= at) continue
      seen.set(chatId, at)
      state.chats[chatId] = { ...entry, personaId: entry.personaId || id }
    }
    for (const [key, at] of Object.entries(source.memoryCutoffs || {})) {
      const cutoffs = (state.memoryCutoffs ??= {})
      cutoffs[key] = Math.max(Number(cutoffs[key]) || 0, at)
    }
  }
  merge(
    state,
    dataOwner(cfg) || cfg?.persona?.current || '',
    existsSync(file) ? statSync(file).mtimeMs : 0,
  )
  for (const { id } of personaDataRoots(cfg).slice(1)) {
    const legacy = dataDir('persona-data', id, 'sessions.json')
    if (existsSync(legacy)) merge(readMap(legacy), id, statSync(legacy).mtimeMs)
  }
  state.accountRooms = true
  return Boolean(
    existsSync(file) || Object.keys(state.chats).length || state.bindings || state.memoryCutoffs,
  )
}

const cutoffCache = new Map<string, Record<string, number>>()

export function createSessionStore({ getConfig, scope }: CreateSessionStoreOptions) {
  const pnow = () => personaNow(getConfig())
  const mapFile = () => dataDir('sessions.json')
  let checked = ''
  // 锁只覆盖同步的读、修改和替换。模型调用、宿主 API 和归档都在锁外等待。
  const updateMap = (edit: (state: SessionMap) => boolean) => {
    const file = mapFile()
    const path = join(ensureDir(dirname(file)), '.sessions.lock.sqlite')
    const existing = lstatSync(path, { throwIfNoEntry: false })
    if (existing && (!existing.isFile() || existing.nlink !== 1))
      throw Error('会话锁文件不是独立文件')
    const lock = acquireStoreLock(path)
    try {
      const state = readMap(file)
      const migrated =
        checked !== file && !state.accountRooms && importSessions(getConfig(), file, state)
      const changed = edit(state)
      if (typeof changed !== 'boolean') throw Error('会话映射更新必须同步返回是否有改动')
      if (changed || migrated) {
        state.accountRooms = true
        writeJson(file, state)
      }
      checked = file
      cutoffCache.set(file, state.memoryCutoffs || {})
      return state
    } finally {
      lock.close()
    }
  }
  const map = () => {
    const file = mapFile()
    const state = readMap(file)
    if (checked !== file && !state.accountRooms) return updateMap(() => false)
    checked = file
    return state
  }
  const chatDir = () => dataDir('chatlog')
  const sessionAccounts = new Map<string, string>()
  const sessionPersona = new Map<string, string>()

  const memoryCutoffs = () => {
    const file = mapFile()
    if (!cutoffCache.has(file)) cutoffCache.set(file, map().memoryCutoffs || {})
    return cutoffCache.get(file)!
  }
  function memoryResetAt(qq, account = scope) {
    if (!qq) return 0
    const cutoffs = memoryCutoffs()
    const key = account ? roomKey({ ...account, type: 'private', id: qq }) : qq

    return Math.max(Number(cutoffs[key]) || 0, Number(cutoffs[qq]) || 0)
  }
  function chatMemoryCutoff(chatId, uid) {
    const qq = isPrivateRoom(chatId) ? userOf(chatId) : isSharedRoom(chatId) ? uid : ''
    return memoryResetAt(qq, scopeOfRoom(chatId) || scope)
  }
  function isBeforeMemoryReset(chatId, uid, at) {
    const cutoff = chatMemoryCutoff(chatId, uid)
    return cutoff > 0 && (Number(at) || 0) <= cutoff
  }
  function historyVisible(chatId, uid, time) {
    const at = Number(time) || 0
    return !isBeforeMemoryReset(chatId, uid, at < 1e12 ? at * 1000 : at)
  }
  // 每个 hub 只管理本实例的聊天；写入时重读整个映射，避免覆盖其它机器人的改动。
  function archiveNamespace(selfId?: string) {
    const key = [scope?.platform, scope?.botId, selfId, pnow(), privacyScope(getConfig())]
    return 'account:' + createHash('sha256').update(JSON.stringify(key)).digest('hex')
  }
  let rejected: Map<string, RejectionRecord> | undefined
  const empty: RejectionRecord = { failures: 0, ids: [], evidence: [] }
  function rejection(chatId: string) {
    rejected ??= new Map(Object.entries(map().rejected || {}))
    return rejected.get(chatId) ?? empty
  }
  function excluded(chatId: string, id: unknown) {
    return !!id && rejection(chatId).ids.includes(String(id))
  }
  function rejectInput(chatId: string, key: string, batch: Batch) {
    let result: { sessionId: string; failures: number } | undefined
    const current = updateMap((state) => {
      const entry = state.chats[chatId]
      if (!entry || sessionKey(entry.sessionId) !== key) return false
      const previous = state.rejected?.[chatId] ?? empty
      const next = { ...combineBatch(previous, batch), failures: previous.failures + 1 }
      ;(state.rejected ??= {})[chatId] = next
      // 使被拒绝的宿主会话失效。保留其他会话、排队中的消息和已计费用量。
      delete state.chats[chatId]
      if (state.bindings) delete state.bindings[key]
      result = { sessionId: entry.sessionId, failures: next.failures }
      return true
    })
    rejected = new Map(Object.entries(current.rejected || {}))
    return result
  }
  function accepted(chatId: string, key: string) {
    if (!rejection(chatId).failures) return
    const current = updateMap((state) => {
      const record = state.rejected?.[chatId]
      if (!record?.failures || sessionKey(state.chats[chatId]?.sessionId) !== key) return false
      record.failures = 0
      return true
    })
    rejected = new Map(Object.entries(current.rejected || {}))
  }
  function filterHistory(chatId, messages) {
    return messages.filter(
      (message) => message && !excluded(chatId, message.id) && historyVisible(chatId, message.userId, message.createdAt),
    )
  }

  return {
    pnow, archiveNamespace, rejection, excluded, rejectInput, accepted,
    mapFile,
    map,
    updateMap,
    chatDir,
    sessionAccounts,
    sessionPersona,
    memoryCutoffs,
    memoryResetAt,
    chatMemoryCutoff,
    isBeforeMemoryReset,
    historyVisible,
    filterHistory,
  }
}
