import { emitAdapterMessage } from '../../../../src/core/message/satori/event.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { isIP } from 'node:net'
import { isPrivateIp } from '../../../../src/core/net/index.ts'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { decoder } from './protocol/decoder/index.ts'
import { Internal } from './protocol/bot/internal.ts'
import { parameters } from './protocol/arguments.ts'
import { h } from '../../../../src/core/message/element/element.ts'
import type { AdapterRuntime } from '../../../../src/types/adapter/adapter.ts'
import type { Message } from '../../../../src/types/adapter/bot.ts'

const eventNames = {
  roomState: 'room-state',
  broadcastMessage: 'broadcast',
  broadcastAck: 'broadcast-ack',
  music: 'music-play',
  bankCallback: 'bank-update',
  stock: 'stock-update',
  mediaWhitelistList: 'media-whitelist-list',
  mediaWhitelistEvent: 'media-whitelist-event',
  roomRestriction: 'room-restriction',
  muteList: 'mute-list',
  muteEvent: 'mute-event',
  blacklistList: 'blacklist-list',
  blacklistEvent: 'blacklist-event',
  mailboxMessage: 'mailbox',
}

function isRemoteMedia(url: string) {
  const host = URL.parse(url)
    ?.hostname.replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  return (
    host &&
    host !== 'localhost' &&
    !host.endsWith('.localhost') &&
    (!isIP(host) || !isPrivateIp(host))
  )
}

function elementsOf(content: string, users: any[]) {
  const elements = []
  const tokens =
    /\[(https?:\/\/[^\s\]]+)\]|\[([*@_])(.+?)\2\]|https?:\/\/[^\s<>"'\[\]]+?\.(?:png|jpe?g|gif|webp|weba)(?:[#?@][^\s<>"'\[\]]*)?/gi
  let offset = 0
  for (const match of content.matchAll(tokens)) {
    if (offset < match.index) elements.push(h.text(content.slice(offset, match.index)))
    const url = match[1] || match[0]
    if (match[2] === '_') elements.push(h('sharp', { id: match[3] }))
    else if (match[2] === '@') elements.push(h.at(match[3]))
    else if (match[2] === '*') {
      const user = users.find((row) => row.username === match[3])
      elements.push(user ? h.at(user.uid, match[3]) : h.text('@' + match[3]))
    } else if (!isRemoteMedia(url)) elements.push(h.text(match[0]))
    else if (/\.weba(?:$|[?#])/i.test(url)) elements.push(h.voice(url))
    else if (/\.(?:mp4|webm|ogg)(?:$|[?#])/i.test(url)) elements.push(h.video(url))
    else if (/#e$|\.(?:png|jpe?g|gif|webp)(?:$|[?#@])/i.test(url)) {
      const marked = url.endsWith('#e')
      if (match[1] || marked || /^(?:[\w-]+\.)*iirose\.com$/i.test(URL.parse(url)?.hostname ?? ''))
        elements.push(h.image(url.replace(/#e$/, ''), marked ? { sticker: true } : {}))
      else elements.push(h.text(match[0]))
    } else elements.push(h.text(match[0]))
    offset = match.index + match[0].length
  }
  if (offset < content.length) elements.push(h.text(content.slice(offset)))
  return elements
}

export function roseConnection(
  config,
  user,
  runtime: AdapterRuntime,
  signal: AbortSignal,
  transmit: (text: string) => void,
  switchRoom: () => void,
  sendMessage,
  messages: Map<string, Message>,
  directory?: string,
) {
  const connectedAt = Math.floor(Date.now() / 1000)
  const cache = new Map()
  const diskKeys = new Set([
    'wsdata/userlist.json',
    'wsdata/roomlist.json',
    'wsdata/roomState.json',
    'wsdata/broadcastCount.json',
  ])
  async function load(key: string) {
    if (!cache.has(key) && directory && diskKeys.has(key)) {
      try {
        const value = JSON.parse(await readFile(join(directory, key), 'utf8'))
        if (!cache.has(key)) cache.set(key, value)
      } catch (error) {
        if (error.code !== 'ENOENT') runtime.log?.('蔷薇协议缓存读取失败：' + key)
      }
    }
    return cache.get(key) ?? null
  }
  const writes = new Map<string, Promise<void>>()
  async function save(key: string, value: unknown) {
    cache.set(key, value)
    if (!directory || !diskKeys.has(key)) return
    const file = join(directory, key)
    const write = (writes.get(key) || Promise.resolve())
      .then(async () => {
        await mkdir(join(directory, 'wsdata'), { recursive: true })
        const temp = file + '.' + randomUUID() + '.tmp'
        try {
          await writeFile(temp, JSON.stringify(value), { mode: 0o600 })
          await rename(temp, file)
        } finally {
          await rm(temp, { force: true })
        }
      })
      .catch(() => runtime.log?.('蔷薇协议缓存写入失败：' + key))
    writes.set(key, write)
    await write
    if (writes.get(key) === write) writes.delete(key)
  }
  const waiters = new Set<{
    prefixes: string[]
    matches?: (text: string) => boolean
    consume: boolean
    finish: (data?: string) => void
  }>()
  const membership = new Map<string, { kind: string; timer: AbortController }>()
  function cancel() {
    for (const waiter of waiters) waiter.finish()
    for (const { timer } of membership.values()) timer.abort()
    membership.clear()
  }
  signal.addEventListener('abort', cancel, { once: true })
  function wait(payload: string, prefixes: string[], options) {
    if (signal.aborted) return Promise.resolve({ data: null, reason: 'disposed' })
    return new Promise<{ data: string; reason?: string }>((resolve, reject) => {
      const entry = {
        prefixes,
        matches: options.matches,
        consume: options.stopPropagation !== false,
        finish(data?: string) {
          clearTimeout(timer)
          waiters.delete(entry)
          resolve(data === undefined ? { data: null, reason: 'timeout' } : { data })
        },
      }
      const timer = setTimeout(() => entry.finish(), options.timeout ?? config.timeout ?? 15000)
      waiters.add(entry)
      try {
        transmit(payload)
      } catch (error) {
        clearTimeout(timer)
        waiters.delete(entry)
        reject(error)
      }
    })
  }
  const log = (message) => runtime.log?.(String(message))
  const account = {
    user,
    config,
    selfId: config.uid,
    userId: config.uid,
    cache,
    load,
    save,
    wait,
    transmit,
    sendMessage,
    wsClient: {
      get loginObj() {
        return { n: config.usename, r: config.roomId, uid: config.uid }
      },
      switchRoom,
    },
    ctx: { config, http: { get: async (url: string) => (await fetch(url, { signal })).text() } },
    getSelf: () => user,
    getUser: (id) => (cache.get('wsdata/userlist.json') || []).find((row) => row.uid === id),
    loggerWarn: log,
    loggerError: log,
    loggerInfo: log,
    logInfo: log,
    logger: { error: log },
    internal: undefined,
    awaitingUserListRefresh: true,
    onUserListUpdated() {
      this.awaitingUserListRefresh = true
    },
    handleStockUpdate(data) {
      cache.set('stock', data)
    },
    handleBankUpdate(data) {
      cache.set('bank', data)
    },
    async sendAndWaitForResponse(payload, prefix, stopPropagation = true, timeout?) {
      return (await wait(payload, [prefix], { timeout, stopPropagation })).data
    },
  }
  account.internal = new Internal(account)
  let sequence = Promise.resolve()
  function chat(row, direct: boolean, history: boolean) {
    if (!row.uid || String(row.uid).toLowerCase() === config.uid || !row.messageId) return
    const channelId = direct ? row.uid : config.roomId
    const id = String(row.messageId)
    const key = JSON.stringify([channelId, id])
    if (messages.has(key)) return
    const content = (row.message ?? [row.musicName, row.musicSinger].filter(Boolean).join(' — '))
      .replace(/^(?:(?:&#092;){3}|\\{3})\*\r?\n/, '')
      .replace(/\\(https?:\/\/)/g, '$1')
    const elements = elementsOf(content, cache.get('wsdata/userlist.json') || [])
    const quote = row.replyMessage?.find((ref) => ref && typeof ref.message === 'string')
    if (quote) {
      const source = Array.from(messages.values())
        .reverse()
        .find(
          (m) =>
            m.channelId === channelId &&
            m.userName === quote.username &&
            m.content === quote.message,
        )
      if (source) elements.unshift(h.quote(source.id))
    }
    const msg = {
      id,
      channelId,
      content,
      elements,
      userId: row.uid,
      userName: row.username,
      createdAt: row.timestamp * 1000,
    }
    messages.set(key, msg)
    if (messages.size > (config.sessionCacheSize || 500))
      messages.delete(messages.keys().next().value!)
    if (!history)
      emitAdapterMessage(runtime, {
        ...msg,
        type: direct ? 'private' : 'group',
        messageId: id,
        timestamp: msg.createdAt,
        raw: row,
      })
  }
  function member(data) {
    const event = {
      user: { id: data.uid, name: data.username },
      guild: { id: config.roomId },
      raw: data,
    }
    const previous = membership.get(data.uid)
    if (previous) {
      previous.timer.abort()
      membership.delete(data.uid)
      if (previous.kind !== data.type && !data.isMove) {
        runtime.emitEvent?.('iirose/guild-member-refresh', event)
        return
      }
    }
    const name = data.type === 'join' ? 'guild-member-added' : 'guild-member-removed'
    if (data.isMove || config.refreshTimeout === 0) {
      runtime.emitEvent?.(name, event)
      return
    }
    const timer = new AbortController()
    membership.set(data.uid, { kind: data.type, timer })
    void delay(config.refreshTimeout ?? 15000, undefined, {
      signal: AbortSignal.any([timer.signal, signal]),
    })
      .then(() => {
        membership.delete(data.uid)
        runtime.emitEvent?.(name, event)
      })
      .catch(() => {})
  }
  async function decode(text: string) {
    if (signal.aborted) return
    const packet = await decoder(account, text)
    if (config.fullDebugMode)
      log('蔷薇报文 ' + Buffer.byteLength(text) + ' 字节 ' + Object.keys(packet).join(', '))
    if (signal.aborted) return
    if (packet.manyMessage?.length) {
      const history = []
      for (const row of packet.manyMessage.slice().reverse()) {
        const old = row.timestamp < connectedAt
        if (old) history.push(row)
        if (row.type === 'publicMessage' || row.type === 'privateMessage')
          chat(row, row.type === 'privateMessage', old)
        if (row.type === 'memberUpdate' && row.payload && !old) member(row.payload)
      }
      if (history.length) runtime.emitEvent?.('iirose/history', history)
      return
    }
    for (const [kind, data] of Object.entries<any>(packet)) {
      if (kind === 'selfStatus' && data.uid?.toLowerCase() === config.uid)
        Object.assign(account.user, { name: data.username, avatar: data.avatar })
      if (kind === 'publicMessage' || kind === 'privateMessage' || kind === 'musicMessage')
        chat(data, kind === 'privateMessage', false)
      else if (kind === 'messageDeleted') {
        const channelId = data.channelId.replace(/^private:/, '')
        messages.delete(JSON.stringify([channelId, data.messageId]))
        runtime.emitEvent?.('message-deleted', {
          channel: { id: channelId, type: data.channelId.startsWith('private:') ? 1 : 0 },
          message: { id: data.messageId },
          user: { id: data.userId },
        })
      } else {
        runtime.emitEvent?.('iirose/' + (eventNames[kind] || kind), data)
        if (kind === 'memberUpdate') member(data)
        if (kind === 'mailboxMessage' && data.type) runtime.emitEvent?.('iirose/' + data.type, data)
        if (kind === 'broadcastAck') await account.internal.recordBroadcastAck()
      }
    }
  }
  return {
    cancel,
    cache,
    user,
    receive(text: string) {
      for (const w of waiters)
        if (
          w.prefixes.some((prefix) => text.startsWith(prefix)) &&
          (!w.matches || w.matches(text))
        ) {
          w.finish(text)
          if (w.consume) return
          break
        }
      sequence = sequence
        .then(() => decode(text))
        .catch(() => runtime.log?.('忽略无法解析的 IIROSE 报文'))
    },
    invoke(action: string, params = {}) {
      if (!Object.hasOwn(parameters, action)) throw Error('未知的 IIROSE API ' + action)
      return account.internal[action](...parameters[action].map((name) => params[name]))
    },
  }
}
