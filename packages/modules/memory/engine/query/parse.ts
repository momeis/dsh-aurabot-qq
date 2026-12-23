import { chatId as accountId } from '../../../../../src/core/bot/id.ts'
import { roomId, isPrivateRoom } from '../../../../../src/core/bot/room.ts'

import { randomUUID } from 'node:crypto'
import { isPermanentTier } from './rules.ts'
import {
  type NormalizeRelationOptions,
  type CompressionClustersOptions,
  isCurrent,
  saidTime,
  looksLikeRuleMemory,
} from './query.ts'

export function parseReflection(out) {
  const str = (t) => String(typeof t === 'string' ? t : t?.text || '').trim()
  const obj = String(out || '').match(/\{[\s\S]*\}/)
  if (obj) {
    try {
      const j = JSON.parse(obj[0])
      if (Array.isArray(j.insights) || Array.isArray(j.style)) {
        return {
          insights: (j.insights || []).map(str).filter(Boolean),
          style: (j.style || []).map(str).filter(Boolean),
        }
      }
    } catch (error) {}
  }
  const arr = String(out || '').match(/\[[\s\S]*\]/)
  try {
    return { insights: arr ? JSON.parse(arr[0]).map(str).filter(Boolean) : [], style: [] }
  } catch (error) {
    return { insights: [], style: [] }
  }
}

export function parseFacts(out) {
  const s = String(out || '')
  const start = s.includes('[{') ? s.indexOf('[{') : s.indexOf('[')
  if (start < 0) return null
  const body = s.slice(start)
  const clean = (x) => x.replace(/,\s*([\]}])/g, '$1')
  const whole = body.slice(0, body.lastIndexOf(']') + 1)
  const cut = clean(body.slice(0, body.lastIndexOf('}') + 1))
  for (const text of [whole, clean(whole), cut ? cut + ']' : '']) {
    try {
      const arr = JSON.parse(text)
      if (Array.isArray(arr)) return arr
    } catch (error) {}
  }
  return null
}

export function parseExtraction(out) {
  const text = String(out || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && (text.indexOf('[') < 0 || start < text.indexOf('['))) {
    if (end <= start) return null
    try {
      const result = JSON.parse(text.slice(start, end + 1).replace(/,\s*([\]}])/g, '$1'))
      if (Array.isArray(result.facts)) return result
      if (
        Array.isArray(result.people) ||
        Array.isArray(result.relations) ||
        (result.chat && typeof result.chat === 'object' && !Array.isArray(result.chat))
      )
        return { ...result, facts: [] }
    } catch (error) {}
    return null
  }
  const facts = parseFacts(out)
  return facts ? { facts } : null
}

export function normalizeRelation(
  x,
  {
    chatId = '',
    names = new Map(),
    owner = '',
    owners = new Set(owner ? [owner] : []),
  }: NormalizeRelationOptions = {},
) {
  const word = (v) => (typeof v === 'string' ? v.trim() : '')
  let subj = word(x?.subj)
  let pred = word(x?.pred)
  let obj = word(x?.obj)
  if (
    !subj ||
    !pred ||
    !obj ||
    subj === obj ||
    [subj, pred, obj].some((v) => v.length > 20) ||
    looksLikeRuleMemory(pred)
  )
    return null
  let subjQq = accountId(x.subj_qq)
  let objQq = accountId(x.obj_qq)
  const author = String(x.speaker || (isPrivateRoom(chatId) ? roomId(chatId) : ''))
  if (!names.has(author)) return null
  const who = names.get(author)

  if (who && obj === who && subj !== who) {
    ;[subj, obj] = [obj, subj]
    ;[subjQq, objQq] = [objQq, subjQq]
  }
  if (!owners.has(author) && subjQq !== author && objQq !== author && subj !== who && obj !== who)
    return null
  return {
    id: randomUUID().slice(0, 8),
    subj,
    subjQq,
    pred,
    obj,
    objQq,
    chatId,
    speaker: author,
    quote: String(x?.quote || '').trim().slice(0, 120),
    at: Date.now(),
  }
}

export const relationText = (r) => `${r.subj} ${r.pred} ${r.obj}`
export const relationPair = (r) => [r.subjQq || r.subj, r.objQq || r.obj].sort().join('|')
export const relationHas = (r, qq, names = []) =>
  String(r.subjQq || '') === String(qq) ||
  String(r.objQq || '') === String(qq) ||
  (!r.subjQq && names.includes(r.subj)) ||
  (!r.objQq && names.includes(r.obj))

export const COMPRESS = { maxCallsPerRun: 2, minItems: 4, maxItems: 8, minChars: 8, maxChars: 120 }
const COMPRESS_SENSITIVE = /密码|口令|验证码|token|api.?key|secret|身份证|银行卡/i

export function compressionClusters(
  items,
  {
    now = Date.now(),
    afterDays = 14,
    minItems = COMPRESS.minItems,
  }: CompressionClustersOptions = {},
) {
  const days = Math.max(0, Number(afterDays) || 0)
  const cutoff = now - days * 86400_000
  const by = new Map()
  for (const m of Array.isArray(items) ? items : []) {
    if (!m || !isCurrent(m, now) || m.kind === 'seen' || m.compressedAt || m.followUp) continue
    if (isPermanentTier(m.tier) || m.source === 'abstract') continue
    if (!['auto', 'event', 'diary'].includes(String(m.source || ''))) continue
    const at = saidTime(m) || 0
    if (!at || at > cutoff) continue
    const group = m.scope === 'group'
    const chatId = String(m.chatId || '')
    const about = String(m.about || '')
    const key = JSON.stringify([group, chatId, about, group && m.selfId])
    if (!by.has(key))
      by.set(key, { key, chatId, scope: group ? 'group' : '', about, aboutName: '', items: [] })
    const c = by.get(key)
    if (!c.aboutName && m.aboutName) c.aboutName = String(m.aboutName)
    c.items.push(m)
  }
  const out = []
  for (const c of by.values()) {
    if (c.items.length < Math.max(2, Number(minItems) || COMPRESS.minItems)) continue

    c.items.sort((a, b) => (saidTime(a) || 0) - (saidTime(b) || 0))
    const items = c.items.slice(-COMPRESS.maxItems)
    const abouts = new Set(items.map((m) => String(m.about || '')))
    const about = abouts.size === 1 ? [...abouts][0] : ''
    out.push({
      key: c.key,
      chatId: c.chatId,
      scope: c.scope,
      about,
      aboutName: about ? c.aboutName : '',
      ids: items.map((m) => String(m.id)),
      items,
    })
  }

  out.sort((a, b) => a.key.localeCompare(b.key))
  return out
}

export function parseAbstract(out) {
  const hit = String(out || '').match(/\{[\s\S]*\}/)
  if (!hit) return ''
  try {
    const j = JSON.parse(hit[0])
    const t = typeof j === 'string' ? j : j && (j.text ?? j.abstract ?? j.impression)
    return String(t || '')
      .replace(/\s+/g, ' ')
      .trim()
  } catch (error) {
    return ''
  }
}

export function parseAbstractAnchors(out, allowedIds = []) {
  const hit = String(out || '').match(/\{[\s\S]*\}/)
  if (!hit) return []
  try {
    const j = JSON.parse(hit[0])
    const raw = Array.isArray(j?.anchors) ? j.anchors : []
    const allowed = new Set(
      (Array.isArray(allowedIds) ? allowedIds : allowedIds ? [allowedIds] : []).map((id) =>
        String(id).replace(/^#/, ''),
      ),
    )
    const picked: string[] = []
    for (const value of raw) {
      const id = String(
        typeof value === 'string' || typeof value === 'number' ? value : value?.id ?? '',
      )
        .replace(/^#/, '')
        .trim()
      if (!id || !allowed.has(id) || picked.includes(id)) continue
      picked.push(id)
      if (picked.length >= 3) break
    }
    return picked
  } catch (error) {
    return []
  }
}

export function checkAbstractText(text, sourceTexts = []) {
  const t = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...t.replace(/\s/g, '')]
  if (chars.length < COMPRESS.minChars) return { ok: false, message: `太短（${chars.length} 字）` }
  if (chars.length > COMPRESS.maxChars) return { ok: false, message: `太长（${chars.length} 字）` }
  if (COMPRESS_SENSITIVE.test(t)) return { ok: false, message: '含敏感词' }
  const source = (Array.isArray(sourceTexts) ? sourceTexts : [sourceTexts]).join(' ')
  const known = new Set([...source.matchAll(/\d{2,}/g)].map((m) => m[0]))
  for (const n of [...t.matchAll(/\d{2,}/g)].map((m) => m[0])) {
    if (!known.has(n)) return { ok: false, message: `出现源记忆里没有的数字 ${n}` }
  }
  return { ok: true, text: t }
}
