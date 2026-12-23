import { emitAdapterMessage } from '../../../../src/core/message/satori/event.ts'
import { DeliveryError } from '../../../../src/core/bot/delivery.ts'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { h, type Element } from '../../../../src/core/message/element/element.ts'
import type { Message } from '../../../../src/types/adapter/bot.ts'
import type { AdapterRuntime } from '../../../../src/types/adapter/adapter.ts'
import { fallback } from '../../messaging.ts'

import { id, video, type videoComments } from '../../../modules/bilibili/comments.ts'
export { parseResponse } from '../../../modules/bilibili/comments.ts'

export const videoChannel = (channel: string) =>
  channel.startsWith('BV:') && video.test(channel.slice(3))
type Feed = 'at' | 'reply'
type Route = { channel: string; oid: string; root: string; rpid: string }
type Cursor = { since: number; newest: number; id: string; time: number }
export function commentChannel(options: {
  file: string
  uid: string
  api: ReturnType<typeof videoComments>
  runtime: AdapterRuntime
  signal: AbortSignal
  ignoreOffline: boolean
  interval: number
}) {
  const { api, signal, uid, runtime } = options
  signal.throwIfAborted()
  mkdirSync(dirname(options.file), { recursive: true })
  const db = new DatabaseSync(options.file)
  db.exec(`CREATE TABLE IF NOT EXISTS comments (
    channel TEXT NOT NULL, rpid TEXT NOT NULL, oid TEXT NOT NULL, root TEXT NOT NULL, PRIMARY KEY(channel,rpid)
  ); CREATE TABLE IF NOT EXISTS feeds (
    feed TEXT PRIMARY KEY, since INTEGER NOT NULL, newest INTEGER NOT NULL, id TEXT NOT NULL, time INTEGER NOT NULL
  )`)
  const messages = new Map<string, Message>()
  const lookup = db.prepare('SELECT * FROM comments WHERE channel=? AND rpid=?')
  const record = db.prepare('INSERT OR IGNORE INTO comments VALUES (?,?,?,?)')
  const checkpoint = db.prepare('INSERT OR REPLACE INTO feeds VALUES (?,?,?,?,?)')
  const started = Math.floor(Date.now() / 1000)
  signal.addEventListener('abort', () => db.close(), { once: true })
  async function receive(item) {
    if (item?.type !== 'reply' || Number(item.business_id) !== 1) return
    const oid = id(item.subject_id)
    const rpid = id(item.source_id)
    if (!oid || !rpid || item.root_id == null || !/^\d+$/.test(String(item.root_id))) return
    const root = id(item.root_id) || rpid
    const linked = /\/video\/(BV[0-9A-Za-z]{10})(?:[/?#]|$)/.exec(item.uri || '')?.[1]
    if (
      /\/(?:opus|read|dynamic)\//.test(item.uri || '') ||
      (item.bvid && linked && item.bvid !== linked)
    )
      return
    let bvid = item.bvid || linked
    if (!video.test(bvid)) {
      const info = await api.videoByAid(oid)
      if (!info || (info.aid != null && id(info.aid) !== oid)) return
      bvid = info.bvid
    }
    signal.throwIfAborted()
    if (!video.test(bvid)) return
    const channel = 'BV:' + bvid
    if (lookup.get(channel, rpid)) return
    const { source, parent } = await api.thread({ oid, root, rpid }, true)
    signal.throwIfAborted()
    if (!source || !id(source.mid) || id(source.mid) === uid || Number(source.state) < 0) return
    const mentioned = [...(item.at_details || []), ...(source.content?.members || [])].some(
      (person) => id(person.mid) === uid,
    )
    const replied = id(parent?.mid) === uid
    if (!mentioned && !replied) return
    const elements: Element[] = []
    if (replied)
      elements.push(
        h('quote', { id: id(parent.rpid) }, [
          h('author', { id: uid }),
          h.text(String(parent.content?.message ?? '')),
        ]),
      )
    if (mentioned) elements.push(h.at(uid))
    const text = source.content?.message
    if (typeof text !== 'string' || !Number(source.ctime)) return
    elements.push(h.text(text))
    for (const row of [source, parent].filter(Boolean)) {
      const key = channel + '/' + row.rpid
      messages.delete(key)
      messages.set(key, {
        id: id(row.rpid),
        channelId: channel,
        channelType: 'channel',
        userId: id(row.mid),
        userName: row.member?.uname,
        content: String(row.content?.message ?? ''),
        createdAt: Number(row.ctime) * 1000,
      })
      if (messages.size > 2000) messages.delete(messages.keys().next().value!)
    }
    if (!record.run(channel, rpid, oid, root).changes) return
    try {
      emitAdapterMessage(runtime, {
        type: 'channel',
        channelId: channel,
        messageId: rpid,
        replyTo: rpid,
        userId: id(source.mid),
        userName: source.member?.uname,
        content: text,
        elements,
        timestamp: Number(source.ctime) * 1000,
      })
    } catch (error) {
      db.prepare('DELETE FROM comments WHERE channel=? AND rpid=?').run(channel, rpid)
      throw error
    }
  }

  async function poll(feed: Feed, active = signal, interval = options.interval) {
    const saved = db.prepare('SELECT * FROM feeds WHERE feed=?').get(feed) as Cursor | undefined
    const cursor: Cursor =
      options.ignoreOffline || !saved
        ? { since: options.ignoreOffline ? started : 0, newest: 0, id: '', time: 0 }
        : saved
    let failures = 0
    while (!active.aborted) {
      let retryAfter = 0
      try {
        const q = new URLSearchParams({ platform: 'web', mobi_app: 'web', build: '0' })
        if (cursor.id) {
          q.set('id', cursor.id)
          q.set(feed + '_time', String(cursor.time))
        }
        const page = await api.notifications(feed, q)
        active.throwIfAborted()
        if (!Array.isArray(page?.items)) throw Error('通知列表无效')
        let newest = cursor.newest
        let older = false
        for (const row of page.items) {
          const at = Number(row[feed + '_time'])
          if (!Number.isFinite(at)) throw Error('通知时间无效')
          if (at < cursor.since) {
            older = true
            continue
          }
          newest = Math.max(newest, at)
          for (const part of Array.isArray(row.items) ? row.items : [row]) {
            const items = Array.isArray(part.item)
              ? part.item
              : (part.item?.items ?? [part.item ?? part])
            for (const item of items) await receive(item)
          }
        }
        signal.throwIfAborted()
        const more = !older && page.cursor?.is_end === false
        const nextId = more ? id(page.cursor.id) : ''
        const nextTime = more ? Number(page.cursor.time) : 0
        if (more && (!nextId || !nextTime || (nextId === cursor.id && nextTime === cursor.time)))
          throw Error('通知游标无效')
        const since = more ? cursor.since : Math.max(newest, cursor.since)
        checkpoint.run(feed, since, more ? newest : 0, nextId, nextTime)
        Object.assign(cursor, { since, newest: more ? newest : 0, id: nextId, time: nextTime })
        failures = 0
        if (more) continue
      } catch (error) {
        if (signal.aborted) return
        retryAfter = Number(error?.retryAfter || 0) * 1000
        if (failures++ === 0) runtime.log?.('哔哩哔哩评论通知读取失败，将退避重试：' + feed)
      }
      await delay(
        Math.max(retryAfter, Math.min(interval * 2 ** Math.min(failures, 6), 300000)),
        undefined,
        { signal: active },
      ).catch(() => {})
    }
  }

  async function send(
    channel: string,
    elements: Element[],
    replyTo?: string,
    mentions: { id: string; name: string }[] = [],
  ) {
    signal.throwIfAborted()
    const quotes = elements.filter((e) => e.type === 'quote' || e.type === 'reply')
    const target = quotes.length ? id(quotes[0].attrs.id) : id(replyTo)
    if (quotes.some((q) => id(q.attrs.id) !== target))
      throw new DeliveryError('哔哩哔哩评论回复目标不唯一', 'rejected')
    const route = target && (lookup.get(channel, target) as Route)
    if (!route) throw new DeliveryError('找不到本账号、本视频的目标评论，已取消发送', 'rejected')
    const message = elements
      .filter((e) => !quotes.includes(e))
      .map(fallback)
      .join('')
      .trim()
    const { rpid } = await api.replyTo(route.oid, route.root, target, message)
    return { id: rpid }
  }
  return {
    poll,
    send,
    message: (channel: string, rpid: string) => messages.get(channel + '/' + rpid),
  }
}
