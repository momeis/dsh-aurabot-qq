import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Schema } from '../../../src/core/config/shape/schema.ts'
import { ownersOn } from '../../../src/core/config/owners.ts'
import { resolveBotRef } from '../../../src/core/config/bot-overrides.ts'
import { roomOf } from '../../../src/core/bot/room.ts'
import { withActiveBot } from '../../../src/core/module/context/bot-scope.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { personaScope } from '../../../src/persona/personas.ts'
import type { Target } from '../../../src/types/core/target.ts'

export const name = '私人日记'
export const usage =
  '每天夜里她会为自己写一篇私人日记，只保存在本机。也可以在面板里翻开日记本、手动写一篇，或重新扫描日记文件夹。'
export const version = '1.2.3'
export const description = '自主生活 · 私人日记：每天夜里写一篇只属于自己的日记，可回看、可手动补写。'
export const platforms = ['*']
export const tab = 'local-diary'

export const config = Schema.object({
  on: Schema.boolean().default(true).title('自动写日记').description('每天到点后自己写一篇私人日记'),
  at: Schema.string().default('23:30').title('每天什么时候写').description('24 小时制 HH:MM'),
  catchUp: Schema.boolean().default(true).title('第二天早上补写').description('第二天 07:00–09:00 发现昨天没写会补一篇'),
  dir: Schema.string().default('').title('日记保存文件夹').description('留空使用插件数据目录下的 diary；填写后为绝对路径'),
  mirror: Schema.boolean().default(true).title('镜像到插件数据').description('使用外部文件夹时，在插件数据里也保存一份'),
  inject: Schema.boolean().default(true).title('聊天时带上最近日记').description('只在和主人的私聊里带入最近三篇的开头'),
  maxRows: Schema.number().min(20).max(2000).step(10).default(200).title('最多读入多少条聊天').description('按一天里的时段均匀取样'),
  mainGroup: Schema.string().default('').title('主要群聊 ID').description('取样时优先保留这个群，留空则不指定'),
})

const HERE = dirname(fileURLToPath(import.meta.url))
const FONT_FILE = [join(HERE, 'assets', 'hand.ttf'), join(HERE, 'hand.ttf')].find((p) => existsSync(p)) || ''

const DEFAULTS = {
  on: true,
  at: '23:30',
  catchUp: true,
  dir: '',
  mirror: true,
  inject: true,
  maxRows: 200,
  mainGroup: '',
}

const DAY_BUCKETS = [
  { from: 5, to: 9, weight: 1.4 }, // 清晨
  { from: 9, to: 12, weight: 1.0 }, // 上午
  { from: 12, to: 14, weight: 1.4 }, // 中午
  { from: 14, to: 18, weight: 0.7 }, // 下午
  { from: 18, to: 20, weight: 1.0 }, // 傍晚
  { from: 20, to: 23, weight: 1.4 }, // 晚上
  { from: 23, to: 24, weight: 1.6 }, // 睡前
  { from: 0, to: 5, weight: 0.6 }, // 深夜
]

const pad = (n: number) => String(n).padStart(2, '0')
const dayKey = (d: Date | number | string = new Date()) => {
  const x = d instanceof Date ? d : new Date(d)
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`
}
const shiftDay = (day: string, delta: number) => {
  const [y, m, d] = day.split('-').map(Number)
  const x = new Date(y, (m || 1) - 1, d || 1)
  x.setDate(x.getDate() + delta)
  return dayKey(x)
}
const clip = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
const quiet = <T>(fn: () => T): T | undefined => {
  try { return fn() } catch { return undefined }
}
const isInside = (parent: string, child: string) => {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
const cleanText = (s: unknown) => String(s ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

function parseAt(at: string) {
  const [h, m] = String(at || '23:30').split(':').map((v) => Number(v) || 0)
  return { h: Math.max(0, Math.min(23, h)), m: Math.max(0, Math.min(59, m)) }
}

function normalizeSettings(raw: any) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const at = /^\d{1,2}:\d{2}$/.test(String(s.at || '')) ? String(s.at) : DEFAULTS.at
  const maxRows = Math.max(20, Math.min(2000, Number(s.maxRows) || DEFAULTS.maxRows))
  return {
    on: s.on !== false,
    at,
    catchUp: s.catchUp !== false,
    dir: String(s.dir || '').trim(),
    mirror: s.mirror !== false,
    inject: s.inject !== false,
    maxRows,
    mainGroup: String(s.mainGroup || '').trim(),
  }
}

type DiaryMeta = Record<string, string>
type DiaryItem = {
  day: string
  file: string
  chars: number
  mood: string
  wish: string
  wishes: string[]
  at: number
  summary: string
}

function parseMd(text: string): { meta: DiaryMeta; body: string } {
  const raw = String(text || '').replace(/\r\n/g, '\n')
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!m) return { meta: {}, body: raw.trim() }
  const meta: DiaryMeta = {}
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':')
    if (i < 0) continue
    const key = line.slice(0, i).trim()
    let value = line.slice(i + 1).trim()
    if (value.startsWith('"') && value.endsWith('"')) {
      try { value = String(JSON.parse(value)) } catch {}
    }
    meta[key] = value
  }
  return { meta, body: raw.slice(m[0].length).trim() }
}

function pickWishes(body: string): string[] {
  const out: string[] = []
  for (const line of String(body || '').split('\n')) {
    const m = line.match(/^[ \t]*(?:#{1,6}[ \t]*)?(?:愿望|心愿)[ \t]*[：:][ \t]*(.+)$/)
    if (!m) continue
    const wish = clip(m[1], 160)
    if (wish && !out.includes(wish)) out.push(wish)
    if (out.length >= 30) break
  }
  return out
}

const joinWishes = (wishes: string[]) => wishes.join('；')

function readWishes(meta: DiaryMeta, body: string): string[] {
  const out: string[] = []
  if (meta.wishes) {
    try {
      const arr = JSON.parse(meta.wishes)
      if (Array.isArray(arr)) {
        for (const x of arr) {
          const wish = clip(x, 160)
          if (wish) out.push(wish)
        }
      }
    } catch {}
  }
  if (!out.length && meta.wish) {
    const wish = clip(meta.wish, 480)
    if (wish) out.push(wish)
  }
  if (!out.length) return pickWishes(body)
  return out.slice(0, 30)
}

function bucketOf(hour: number) {
  const b = DAY_BUCKETS.findIndex((x) => hour >= x.from && hour < x.to)
  return b < 0 ? DAY_BUCKETS.length - 1 : b
}

function allocate(limit: number, buckets: { weight: number; list: any[] }[]) {
  const out = buckets.map(() => 0)
  let left = Math.min(limit, buckets.reduce((n, b) => n + b.list.length, 0))
  if (left <= 0) return out
  const total = buckets.reduce((n, b) => n + b.weight, 0) || 1
  const want = buckets.map((b, i) => Math.min(b.list.length, Math.floor((left * b.weight) / total)))
  want.forEach((n, i) => (out[i] = n))
  left = limit - out.reduce((a, b) => a + b, 0)
  const byFraction = buckets
    .map((b, i) => ({ i, frac: (limit * b.weight) / total - want[i], room: b.list.length - out[i] }))
    .filter((x) => x.room > 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
  for (const x of byFraction) {
    if (left <= 0) break
    const take = Math.min(left, x.room)
    out[x.i] += take
    left -= take
  }
  while (left > 0) {
    let moved = false
    for (let i = 0; i < buckets.length && left > 0; i++) {
      if (out[i] >= buckets[i].list.length) continue
      out[i] += 1
      left -= 1
      moved = true
    }
    if (!moved) break
  }
  return out
}

function spread<T>(list: T[], n: number): T[] {
  if (n <= 0 || !list.length) return []
  if (n >= list.length) return list.slice()
  if (n === 1) return [list[list.length - 1]]
  const out: T[] = []
  for (let i = 0; i < n; i++) out.push(list[Math.round((i * (list.length - 1)) / (n - 1))])
  return out
}

function sampleBucket(list: any[], quota: number): any[] {
  if (quota <= 0 || !list.length) return []
  if (quota >= list.length) return list.slice()
  const groups: any[][] = DAY_BUCKETS.map(() => [])
  for (const row of list) {
    const h = new Date(row.t).getHours()
    groups[bucketOf(h)].push(row)
  }
  for (const g of groups) g.sort((a, b) => Number(a.t) - Number(b.t))
  const counts = allocate(quota, DAY_BUCKETS.map((b, i) => ({ weight: b.weight, list: groups[i] })))
  const out: any[] = []
  groups.forEach((g, i) => {
    if (counts[i] > 0) out.push(...spread(g, counts[i]))
  })
  return out
}

function commandFor(row: any) {
  const id = String(row.chatId || '')
  if (id.startsWith('system:')) return ''
  const room = roomOf(id)
  if (!room) return ''
  if (room.kind === 'group') return `【群聊 ${room.id}】`
  if (room.kind === 'private') return `【私聊 ${room.id}】`
  return `【${room.kind} ${room.id}】`
}

export function apply(ctx: any, _config?: any) {
  const log = ctx.logger
  const baseRoot = () => ctx.dataDir()
  let fallback: any = null
  const ownerTarget = (ref: any): Target => ({
    platform: ref.platform,
    botId: ref.botId,
    type: 'private',
    id: ownersOn(ctx.root?.config || {}, ref.platform, ref.botId)[0] || '0',
  })

  const defaultRef = () => {
    const list = ctx.bots?.list?.() || []
    const primary = list.find((b: any) => b?.platform && b.platform !== 'sandbox') || list[0]
    if (primary) {
      const ref = resolveBotRef({ platform: primary.platform, botId: primary.id || primary.botId || primary.selfId })
      if (ref) return ref
    }
    const owners = ctx.root?.config?.owners || []
    for (const o of owners) {
      if (!o?.platform) continue
      const ref = resolveBotRef({ platform: o.platform, botId: o.botId || o.id || o.selfId })
      if (ref) return ref
    }
    return null
  }

  const refFromReq = (req: any, body?: any) => {
    const q = quiet(() => ctx.server.query(req)) || {}
    const pick = (k: string) => String(body?.[k] ?? q?.[k] ?? '').trim()
    const platform = pick('platform')
    const botId = pick('botId')
    if (platform && botId) return resolveBotRef({ platform, botId })
    return defaultRef()
  }

  const createRuntime = (c: any, ref: any, getConfig: () => any, base: string) => {
    const stateFile = join(base, 'state.json')
    const indexFile = join(base, 'index.json')
    const state: { last: string; running: boolean } = { last: '', running: false }
    const tries: Record<string, { count: number; at: number }> = {}
    let items: DiaryItem[] = []

    const loadState = () => {
      const saved = quiet(() => JSON.parse(readFileSync(stateFile, 'utf8')))
      if (saved && typeof saved.last === 'string') state.last = saved.last
      state.running = false
    }
    const saveState = () => {
      try {
        mkdirSync(base, { recursive: true })
        writeFileSync(stateFile, JSON.stringify({ last: state.last }), 'utf8')
      } catch (e: any) {
        log?.warn?.('local-diary: save state failed', e?.message || e)
      }
    }
    const saveIndex = () => {
      try {
        mkdirSync(base, { recursive: true })
        writeFileSync(indexFile, JSON.stringify(items), 'utf8')
      } catch (e: any) {
        log?.warn?.('local-diary: save index failed', e?.message || e)
      }
    }
    const settings = () => normalizeSettings(getConfig())
    const folder = () => {
      const s = settings()
      return s.dir ? resolve(s.dir) : join(base, 'diary')
    }
    const archiveDir = () => join(base, 'archive')
    const scan = (dir: string): DiaryItem[] => {
      const out: DiaryItem[] = []
      const names = quiet(() => readdirSync(dir)) || []
      for (const f of names) {
        if (!f.endsWith('.md')) continue
        const file = join(dir, f)
        const text = quiet(() => readFileSync(file, 'utf8'))
        if (text == null) continue
        const parsed = parseMd(text)
        const m = basename(f).match(/^(\d{4}-\d{2}-\d{2})/)
        const day = /^\d{4}-\d{2}-\d{2}$/.test(parsed.meta.date || '') ? parsed.meta.date : m ? m[1] : ''
        if (!day) continue
        const wishes = readWishes(parsed.meta, parsed.body)
        const at = quiet(() => statSync(file).mtimeMs) || Date.now()
        out.push({
          day,
          file,
          chars: parsed.body.length,
          mood: parsed.meta.mood || '',
          wish: parsed.meta.wish || wishes.join('；'),
          wishes,
          at,
          summary: clip(parsed.body, 90),
        })
      }
      out.sort((a, b) => a.day.localeCompare(b.day) || a.file.localeCompare(b.file))
      return out
    }
    const rescan = () => {
      const dir = folder()
      items = existsSync(dir) ? scan(dir) : []
      saveIndex()
      return items
    }
    const wrote = (day: string) => items.some((x) => x.day === day) || state.last === day

    const read = (file: string) => {
      const hit = items.find((x) => x.file === file)
      if (!hit) return { ok: false, message: '没有找到这篇日记，可能已经被移走了。' }
      const text = quiet(() => readFileSync(hit.file, 'utf8'))
      if (text == null) return { ok: false, message: '这篇日记读不出来了。' }
      const parsed = parseMd(text)
      return { ok: true, ...hit, ...parsed }
    }

    const toolRead = (args: any = {}) => {
      let list = items.slice()
      const day = String(args.day || '').trim()
      const query = String(args.query || '').trim()
      const limit = Math.max(1, Math.min(10, Number(args.limit) || 3))
      if (day) list = list.filter((x) => x.day === day)
      if (query) {
        list = list.filter((x) => {
          if (x.summary.includes(query)) return true
          const text = quiet(() => readFileSync(x.file, 'utf8')) || ''
          return text.includes(query)
        })
      }
      if (!list.length) return { ok: true, message: day || query ? '没找到对应的日记。' : '还没写过日记。' }
      const picked = list.slice(-limit).reverse()
      const lines = picked.map((x) => {
        const text = quiet(() => readFileSync(x.file, 'utf8')) || ''
        const parsed = parseMd(text)
        return `【${x.day}${x.mood ? ` · ${x.mood}` : ''}】\n${parsed.body.slice(0, 2000)}`
      })
      return { ok: true, message: lines.join('\n\n---\n\n') }
    }

    const pickRows = (rows: any[], s: ReturnType<typeof settings>) => {
      const limit = Math.max(20, Number(s.maxRows) || 200)
      const owners = new Set(ownersOn(c.root?.config || {}, ref.platform, ref.botId))
      const usable: any[] = []
      for (const r of rows || []) {
        const cmd = commandFor(r)
        if (!cmd) continue
        const text = clip(r.text, 220)
        if (!text) continue
        usable.push({ ...r, _cmd: cmd, _text: text })
      }
      if (!usable.length) return []
      const isPrimary = (r: any) => {
        const room = roomOf(String(r.chatId || ''))
        if (!room) return false
        if (room.kind === 'private' && owners.has(room.id)) return true
        return !!(s.mainGroup && room.kind === 'group' && room.id === s.mainGroup)
      }
      const main = usable.filter(isPrimary)
      const other = usable.filter((r) => !isPrimary(r))
      const wantMain = Math.min(main.length, Math.ceil(limit * 0.7))
      let picked = sampleBucket(main, wantMain)
      const rest = limit - picked.length
      if (rest > 0) picked = picked.concat(sampleBucket(other, rest))
      const have = new Set(picked.map((r) => r.t + '|' + r.chatId + '|' + r.who))
      const mainLeft = main.filter((r) => !have.has(r.t + '|' + r.chatId + '|' + r.who))
      picked = picked.concat(sampleBucket(mainLeft, limit - picked.length))
      picked.sort((a, b) => Number(a.t) - Number(b.t))
      return picked
    }

    const collect = (day: string, s: ReturnType<typeof settings>) => {
      let rows: any[] = []
      try {
        const account = ref ? { platform: ref.platform, botId: ref.botId } : undefined
        rows = (c.chat?.chatLogOf?.(day, account) || []) as any[]
      } catch (e: any) {
        log?.warn?.('local-diary: chatLogOf failed', e?.message || e)
      }
      const picked = pickRows(rows, s)
      const lines: string[] = []
      let lastChat = ''
      for (const r of picked) {
        const at = new Date(Number(r.t))
        const hhmm = `${pad(at.getHours())}:${pad(at.getMinutes())}`
        if (r._cmd !== lastChat) {
          lastChat = r._cmd
          lines.push(r._cmd)
        }
        lines.push(`${hhmm} ${r.who === 'bot' ? '我' : '对方'}：${r._text}`)
      }
      let moodTag = ''
      let moodLine = ''
      try {
        const mood = c.get?.('mood')
        const st = mood?.state?.(ref)
        if (st) {
          moodTag = clip(st.label || '', 20)
          const top = st.emotionTop?.[0]?.label || st.emotionTop?.[0]?.key || ''
          moodLine = clip(`你现在心情 ${st.value}/100（${st.label || moodTag}${top ? `·偏${top}` : ''}）`, 400)
        }
        if (!moodTag) moodTag = clip(mood?.label?.(ref) || '', 20)
      } catch {}
      if (!moodLine) moodLine = moodTag
      const seen: any[] = []
      try {
        const memory = c.get?.('memory')
        const store = memory?.forBot?.(ref) || memory
        const raw = store?.timeline?.({ kind: 'seen' })
        if (Array.isArray(raw)) {
          for (const x of raw) {
            const at = Number(x?.at || x?.saidAt || x?.t || 0)
            if (at && dayKey(new Date(at)) !== day) continue
            const text = clip(x?.title || x?.text || x?.displayText || '', 120)
            if (text) seen.push({ text, platform: x?.meta?.url ? String(x?.meta?.platform || '') || '链接' : '' })
          }
        }
      } catch {}
      return { rows: picked, lines: lines.slice(-1200), moodTag, moodLine, seen }
    }

    const buildPrompt = (day: string, material: ReturnType<typeof collect>) => {
      const today = day === dayKey()
      const parts: string[] = []
      parts.push(today
        ? `今天（${day}）快过完了。下面是今天你身边的聊天，还有你今天碰到的一些事。用不用随你，不用全塞进去。`
        : `${day} 那天已经过去了，昨晚没来得及写，现在补上。下面是那天你身边的聊天，还有那天你碰到的一些事。用不用随你，不用全塞进去。`)
      if (material.lines.length) parts.push(`--- 今天的聊天（${material.rows.length} 条，抽了一部分）---\n${material.lines.join('\n')}`)
      else parts.push('--- 今天几乎没人跟你说话，挺安静的。---')
      if (material.seen.length) {
        const list = material.seen.slice(0, 12).map((x: any) => `- ${clip(x.text, 120)}${x.platform ? `（${clip(x.platform, 20)}）` : ''}`)
        parts.push(`--- 今天你看过这些 ---\n${list.join('\n')}`)
      }
      if (material.moodLine) parts.push(`--- 你现在的心情 ---\n${material.moodLine}`)
      parts.push([
        '现在写今天的日记。这本子只有你自己看，不会发给任何人，主人也不会自动读到。',
        '想写多长就写多长，想怎么排版就怎么排版，只写一句「今天没什么好说的」也行；不用写成总结报告，也不用说漂亮话。',
        '这里只有你，捡你真正在意的写：谁说了什么让你记着了、你当时怎么想的、有什么没说出的话、今天吃到或看到的东西。',
        '写完以后，如果今天确实有想许的愿——想做的事、想要的、想跟谁一起的——就在最后写下来，每个愿望单独一行，以「愿望：」开头接一句。',
        '想许几个就许几个，一个、两个、五个都行；没有想许的就别写，别为了凑数硬编。写不写、写几个、写什么，全看你此刻想不想。',
        '明天你可能就记不清这些细节了，所以写给明天那个记性不好的自己看。',
      ].join('\n'))
      return parts.join('\n\n')
    }

    const run = async ({ day, auto }: { day?: string; auto?: boolean } = {}) => {
      if (state.running) return { ok: false, message: '正在写日记，稍等一会儿。' }
      const targetDay = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? String(day) : dayKey()
      state.running = true
      try {
        const s = settings()
        const dir = folder()
        mkdirSync(dir, { recursive: true })
        const material = collect(targetDay, s)
        const prompt = buildPrompt(targetDay, material)
        const roomTarget = ref ? ownerTarget(ref) : undefined
        let text = ''
        try {
          text = String(
            (await c.chat.runSystemTurn('local-diary', '写私人日记', prompt, {
              timeoutMs: 300000,
              noTools: true,
              maxOutputTokens: 8192,
              roomTarget,
              key: ref?.key,
            })) || '',
          )
        } catch (e: any) {
          log?.warn?.('local-diary: model failed', e?.message || e)
          return { ok: false, message: '写日记时模型调用失败：' + (e?.message || e) }
        }
        text = cleanText(text)
        if (!text) return { ok: false, message: '这次没有写出内容，稍后再试。' }
        const wishes = pickWishes(text)
        const baseName = targetDay
        let file = join(dir, baseName + '.md')
        for (let i = 2; existsSync(file); i++) file = join(dir, `${baseName}-${i}.md`)
        const now = new Date()
        const front = ['---', 'date: ' + targetDay, 'mood: ' + JSON.stringify(material.moodTag || '')]
        front.push('chats: ' + material.rows.length)
        front.push('written: ' + `${dayKey(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}`)
        const wish = wishes.length ? joinWishes(wishes) : ''
        if (wish) front.push('wish: ' + JSON.stringify(wish))
        if (wishes.length > 1) front.push('wishes: ' + JSON.stringify(wishes))
        front.push('---', '')
        writeFileSync(file, front.join('\n') + text + '\n', 'utf8')
        if (s.mirror && !isInside(base, dir)) {
          const copy = join(archiveDir(), basename(file))
          quiet(() => {
            mkdirSync(archiveDir(), { recursive: true })
            writeFileSync(copy, front.join('\n') + text + '\n', 'utf8')
          })
        }
        items = items.filter((x) => x.file !== file)
        items.push({
          day: targetDay,
          file,
          chars: text.length,
          mood: material.moodTag || '',
          wish: wishes.length ? joinWishes(wishes) : '',
          wishes,
          at: Date.now(),
          summary: clip(text, 120),
        })
        items.sort((a, b) => a.day.localeCompare(b.day) || a.file.localeCompare(b.file))
        saveIndex()
        try {
          const memory = c.get?.('memory')
          const tags = ['私人日记', ...(wishes.length ? ['愿望'] : [])]
          await memory?.add?.(
            {
              text: `我在私人日记里写过（${targetDay}）：${clip(text, 240)}${wish ? `；那天我许的愿：${wish}` : ''}`,
              importance: 0.55,
              tags,
              source: 'diary',
            },
            ref,
          )
        } catch (e: any) {
          log?.warn?.('local-diary: memory add failed', e?.message || e)
        }
        if (!state.last || targetDay >= state.last) state.last = targetDay
        saveState()
        log?.info?.(`local-diary: wrote ${basename(file)} (${text.length} chars)`)
        return { ok: true, message: `日记写好了：${file}（${text.length} 字）`, file, chars: text.length }
      } catch (e: any) {
        log?.warn?.('local-diary: run failed', e?.message || e)
        return { ok: false, message: '写日记时出了点问题：' + (e?.message || e) }
      } finally {
        state.running = false
      }
    }

    const attempt = async (day: string) => {
      if (wrote(day)) return true
      const now = Date.now()
      const prev = tries[day]
      if (prev && (prev.count >= 3 || now - prev.at < 10 * 60 * 1000)) return false
      tries[day] = { count: (prev?.count || 0) + 1, at: now }
      const r = await run({ day, auto: true })
      if (r && r.ok) delete tries[day]
      return true
    }

    const tick = async (now = new Date()) => {
      if (state.running) return
      const s = settings()
      if (!s.on) return
      const today = dayKey(now)
      for (const k of Object.keys(tries)) {
        if (k < shiftDay(today, -1)) delete tries[k]
      }
      if (s.catchUp && now.getHours() >= 7 && now.getHours() < 9) {
        const yesterday = shiftDay(today, -1)
        if (!wrote(yesterday) && (await attempt(yesterday))) return
      }
      const { h, m } = parseAt(s.at)
      if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return
      if (wrote(today)) return
      await attempt(today)
    }

    const nextText = () => {
      const s = settings()
      if (!s.on) return '自动写关着'
      const now = new Date()
      const { h, m } = parseAt(s.at)
      const nowMin = now.getHours() * 60 + now.getMinutes()
      if (nowMin >= h * 60 + m && !wrote(dayKey(now))) return '马上（今天还没写）'
      const target = new Date(now)
      target.setHours(h, m, 0, 0)
      if (target <= now) target.setDate(target.getDate() + 1)
      return `${dayKey(target)} ${pad(target.getHours())}:${pad(target.getMinutes())}`
    }

    const openFolder = () => {
      const dir = folder()
      mkdirSync(dir, { recursive: true })
      if (process.platform === 'win32') execFile('explorer.exe', [dir], () => {})
      else if (process.platform === 'darwin') execFile('open', [dir], () => {})
      else execFile('xdg-open', [dir], () => {})
      return { ok: true, message: dir }
    }

    loadState()
    if (existsSync(indexFile)) {
      const saved = quiet(() => JSON.parse(readFileSync(indexFile, 'utf8')))
      if (Array.isArray(saved)) items = saved.filter((x: any) => x && typeof x.file === 'string' && x.file)
    }
    const currentDir = folder()
    if (!items.length || items.some((x) => !existsSync(x.file)) || (items[0]?.file && !isInside(currentDir, items[0].file))) {
      rescan()
    }

    return {
      settings,
      folder,
      items: () => items,
      state,
      rescan,
      read,
      toolRead,
      run,
      tick,
      nextText,
      openFolder,
    }
  }

  const fallbackRuntime = () => {
    if (!fallback) fallback = createRuntime(ctx, null, () => ctx.config, baseRoot())
    return fallback
  }

  const runtimeFor = (ref: any) => {
    if (!ref) return fallbackRuntime()
    try {
      return ctx.forBot(
        ref,
        (scope: any) => createRuntime(scope.ctx, ref, () => scope.config, scope.dataDir()),
        { key: 'local-diary' },
      )
    } catch (e: any) {
      log?.warn?.('local-diary: forBot failed, using fallback', e?.message || e)
      return fallbackRuntime()
    }
  }

  const runtimeFromReq = (req: any, body?: any) => runtimeFor(refFromReq(req, body))
  const runtimeFromChat = (chat: any) => {
    const ref = resolveBotRef(chat?.chatId || chat)
    return runtimeFor(ref)
  }

  // 定时检查：每分钟看一眼，到点或补写时间就写
  ctx.setInterval(() => {
    const list = ctx.bots?.list?.() || []
    const refs: any[] = []
    for (const b of list) {
      if (!b?.platform || b.platform === 'sandbox') continue
      const ref = resolveBotRef({ platform: b.platform, botId: b.id || b.botId || b.selfId })
      if (ref && !refs.some((x) => x.key === ref.key)) refs.push(ref)
    }
    if (!refs.length) {
      const ref = defaultRef()
      if (ref) refs.push(ref)
    }
    for (const ref of refs) {
      const rt = runtimeFor(ref)
      const target = ownerTarget(ref)
      const persona = boundPersona(ctx.root?.config || {}, target)
      withActiveBot(ref, () => personaScope.run(persona, () => rt.tick())).catch((e: any) =>
        log?.warn?.('local-diary: tick failed', e?.message || e),
      )
    }
  }, 60_000)

  // 面板接口
  ctx.server.get('/local-diary/status', async (req: any, res: any) => {
    const rt = runtimeFromReq(req)
    const items = rt.items().slice().reverse()
    ctx.server.send(res, 200, {
      ok: true,
      folder: rt.folder(),
      last: rt.state.last || '',
      running: !!rt.state.running,
      next: rt.nextText(),
      count: items.length,
      today: dayKey(),
      items,
    })
  })

  ctx.server.post('/local-diary/run', async (req: any, res: any) => {
    const body = await ctx.server.body(req).catch(() => ({}))
    const rt = runtimeFromReq(req, body)
    const result = await rt.run({ day: body?.day })
    ctx.server.send(res, 200, { ...result, items: rt.items().slice().reverse(), running: false })
  })

  ctx.server.post('/local-diary/rescan', async (req: any, res: any) => {
    const body = await ctx.server.body(req).catch(() => ({}))
    const rt = runtimeFromReq(req, body)
    rt.rescan()
    const items = rt.items().slice().reverse()
    ctx.server.send(res, 200, { ok: true, count: items.length, items, message: `重新扫描完成，共 ${items.length} 篇日记。` })
  })

  ctx.server.post('/local-diary/read', async (req: any, res: any) => {
    const body = await ctx.server.body(req).catch(() => ({}))
    const rt = runtimeFromReq(req, body)
    ctx.server.send(res, 200, rt.read(String(body?.file || '')))
  })

  ctx.server.post('/local-diary/open', async (req: any, res: any) => {
    const body = await ctx.server.body(req).catch(() => ({}))
    const rt = runtimeFromReq(req, body)
    ctx.server.send(res, 200, rt.openFolder())
  })

  ctx.server.get('/local-diary/hand.ttf', async (_req: any, res: any) => {
    const buf = FONT_FILE ? quiet(() => readFileSync(FONT_FILE)) : undefined
    if (!buf) return ctx.server.send(res, 404, Buffer.from(''))
    ctx.server.send(res, 200, buf, 'font/ttf')
  })

  // 聊天里带入最近三篇的开头（仅主人私聊）
  ctx.prompt.context('local-diary', ({ chat }: any) => {
    const rt = runtimeFromChat(chat)
    if (!rt.settings().inject) return ''
    const room = roomOf(chat?.chatId)
    if (!room || room.kind !== 'private') return ''
    const owners = ownersOn(ctx.root?.config || {}, room.platform, room.botId)
    if (!owners.includes(room.id)) return ''
    const recent = rt.items().slice(-3).reverse()
    if (!recent.length) return ''
    return [
      '你写过这些私人日记（原文用 diary_read 能翻到）：',
      ...recent.map((x: DiaryItem) => `- ${x.day}${x.mood ? `（${x.mood}）` : ''}：${x.summary}`),
    ].join('\n')
  })

  ctx.rule((kind: string) => {
    if (kind !== 'private') return ''
    return '你有私人日记，写给你自己看的。想回忆以前的事、或者主人问起你哪天的事，可以用 diary_read 按日期或关键词翻；日记是私人的，主人要看再给他看。'
  })

  // 日记阅读工具：只允许主人私聊使用
  ctx.tool((where: any) => {
    if (where?.level !== 'full') return []
    if (where?.chat?.kind === 'system') return []
    if (where?.chat?.kind !== 'private') return []
    if (where?.session && Number(where.session?.authority) < 5) return []
    const room = roomOf(where?.chat?.chatId)
    if (!room) return []
    const owners = ownersOn(ctx.root?.config || {}, room.platform, room.botId)
    if (!owners.includes(room.id)) return []
    return [
      ctx.defineTool({
        name: 'diary_read',
        description: '翻看自己以前写的私人日记。可以按日期或关键词找；只会在和主人的私聊里开放。',
        summary: '翻看自己以前写的私人日记',
        properties: {
          day: { type: 'string', description: '日期，格式 YYYY-MM-DD；不填则按关键词或最近几篇找' },
          query: { type: 'string', description: '想找的关键词；不填则按日期或最近几篇找' },
          limit: { type: 'integer', description: '最多看几篇（1–10，默认 3）' },
        },
        async execute(args: any) {
          return runtimeFromChat(where.chat).toolRead(args || {})
        },
      }),
    ]
  })

  // /日记 手动写一篇
  ctx.command('日记')
    .alias('写日记')
    .description('现在就为自己写一篇私人日记')
    .action(async ({ session }: any) => {
      if (!session?.isDirect || !session?.isPrivate || Number(session?.authority) < 5) {
        return '日记是私人的，只能在和主人的私聊里写。'
      }
      const rt = runtimeFor(resolveBotRef(session))
      const r = await rt.run({ day: dayKey() })
      await session.send?.(r.message || '这次没写成。')
    })
}
