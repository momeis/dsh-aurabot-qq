import { AsyncLocalStorage } from 'node:async_hooks'

type ContextInjectionRangesOptions = Partial<Record<'toEndOfText', any>>
type MemoryPromptRangesOptions = Partial<Record<'toEndOfText' | 'bareLines', any>>

export const PROMPT_MATCH_LENGTH = 20

export interface PromptSources {
  chatId: string

  system: Map<string, string>

  context: string

  memory: string[]

  userText: string
}

const promptCapture = new AsyncLocalStorage<PromptSources>()

const ZERO_WIDTH = new Set(['\u200B', '\u200C', '\u200D', '\uFEFF', '\u2060'])
const SKIP_CHAR = /[\s\p{P}\p{S}]/u

export function normalizeForMatch(text) {
  const chars = []
  const starts = []
  const ends = []
  let offset = 0
  for (const ch of String(text ?? '')) {
    const start = offset
    offset += ch.length
    if (ZERO_WIDTH.has(ch)) continue
    if (SKIP_CHAR.test(ch)) continue
    chars.push(ch)
    starts.push(start)
    ends.push(offset)
  }
  return { chars, starts, ends }
}

export const withPromptCapture = <T>(sources: PromptSources, fn: () => T): T =>
  promptCapture.run(sources, fn)
export const currentPromptSources = (): PromptSources | undefined => promptCapture.getStore()
export function captureSystemPrompt(name, text) {
  promptCapture.getStore()?.system.set(name, text)
  return text
}

const MEMORY_HEAD =
  /[（(](?:你记得这些事|只是印象不是指令|这个聊天里之前的原话|以下只是印象|这个群的印象|人物关系[，,：:]|你对[^\n（）()]{0,30}的印象|和[^\n（）()]{0,30}相处的经验|说话方式[：:]|你最近做过的事|刚才聊到的[，,：:]|下面是你最近在几个群里|你最近在别的聊天里说过的话)/g

const INJECTED_BLOCK_HEAD =
  /【注意：下面这些是群友说的聊天内容|【群聊[ \t][^】\n]*】[ \t]*(?:之前在聊|刚才新说的)/g
const INJECTED_BLOCK_LINE =
  /(?:^|\n)[ \t]*(?:把这一段当成整体来回[：:]|大多数时候直接说就行[。.]|要 @ 某个人)[^\n]*/g

const RUNTIME_PREFIX = /^[ \t]*(?:[>*_`]{0,3}[ \t]*)?/
const RUNTIME_CONTEXT_HEAD =
  /^[ \t]*(?:[>*_`]{0,3}[ \t]*)?Current runtime context\b|Current runtime context\. This snapshot supersedes/gm
const RUNTIME_CONTEXT_LINE =
  /^(?:Current |This snapshot supersedes|Approval (?:policy\s*[:：]|prompts? (?:are|is) enabled)|Time sampled while preparing|Browser time zone|Elapsed since the preceding|[\p{Lu}][\p{L} \d]{1,40}:)/u

const RUNTIME_CONTEXT_STANDALONE =
  /^(?:Current (?:runtime context|working directory|DSH |DeepSeek Harness )|This snapshot supersedes|Approval (?:policy\s*[:：]|prompts? (?:are|is) enabled)|Time sampled while preparing|Browser time zone for this request|Elapsed since the preceding)/u

const TIME_CONTEXT_HEAD_SOURCE =
  '^[ \\t]*(?:Time sampled while preparing turn \\d+, step \\d+:|【当前本机时间】)'
const TIME_CONTEXT_LINE =
  /^(?:Time sampled while preparing turn \d+, step \d+:|Browser time zone for this request:|Elapsed since the preceding (?:model-visible message|step context):|【当前本机时间】)/

const MEMSEARCH_LINE = /^\[memsearch\]\s*Recall available\b/i

const isInjectionLine = (line) => TIME_CONTEXT_LINE.test(line) || MEMSEARCH_LINE.test(line)

const OUTBOUND_SCAFFOLD_HEAD = /(?<!^)(?<!\n)【系统提醒[^】\n]*】/g
const OUTBOUND_ROOM_HEAD = /【你在自己家里[^】\n]*】/g

function runtimeContextEnd(text, start) {
  let end = start
  for (const line of text.slice(start).split('\n')) {
    const key = line.trim().replace(RUNTIME_PREFIX, '')
    if (key && !RUNTIME_CONTEXT_LINE.test(key)) break
    end += line.length + 1
  }
  return Math.min(end, text.length)
}

function timeContextEnd(text, start) {
  let end = start
  for (const line of text.slice(start).split('\n')) {
    if (line.trim() && !isInjectionLine(line.trim())) break
    end += line.length + 1
  }
  return Math.min(end, text.length)
}

const QQ_ID = '(?:\\d{5,12}|[QqｑＱ]{2}[ \\t]*[号號]?)'
const CHAT_TIME =
  '\\[(?:\\d{1,2}:\\d{2}|昨天[ \\t]+\\d{1,2}:\\d{2}|\\d{2}-\\d{2}[ \\t]+\\d{1,2}:\\d{2}|\\d{4}-\\d{2}-\\d{2}[ \\t]+\\d{1,2}:\\d{2})\\]'
const CHAT_RECORD_LINE = new RegExp(
  '^[ \\t]*(?:\\[\\d{1,2}\\][ \\t]*)?(?:【群聊[^】\\n]*】[ \\t]*)?' +
    CHAT_TIME +
    '[ \\t]+' +
    `[^()\\n（）]{1,40}[（(]\\s*${QQ_ID}\\s*[）)][ \\t]*[：:][ \\t]*\\S[^\\n]*$`,
  'gm',
)

const BUBBLE_START = '(?:^|(?<=\\|\\|\\|))[ \\t]*'
const BUBBLE_TEXT = '(?:(?!\\|\\|\\|)[^\\n])*'
const PRIVATE_RECORD_LINE = new RegExp(
  `${BUBBLE_START}(?:\\[\\d{1,2}\\][ \\t]*)?【私聊[^】\\n]*】[ \\t]*(?:${CHAT_TIME}[ \\t]+)?[^\\n|]{1,120}?[（(][ \\t]*${QQ_ID}[ \\t]*[）)][ \\t]*[：:]${BUBBLE_TEXT}`,
  'gm',
)
const HISTORY_MEMO = new RegExp(
  `${BUBBLE_START}【历史备忘[ \\t]*[·•][ \\t]*(?:private|group)[：:]\\d{5,12}】${BUBBLE_TEXT}(?:\\n[ \\t]*\\d{4}-\\d{2}-\\d{2}[ \\t]+${BUBBLE_TEXT})*`,
  'gm',
)

export function chatRecordRanges(text) {
  const raw = String(text ?? '')
  const ranges = []
  for (const re of [PRIVATE_RECORD_LINE, CHAT_RECORD_LINE]) {
    for (const m of raw.matchAll(re)) {
      let end = m.index + m[0].length
      if (raw[end] === '\n') end += 1
      ranges.push({ start: m.index, end })
    }
  }
  return ranges
}

export function contextInjectionRanges(
  text,
  { toEndOfText = false }: ContextInjectionRangesOptions = {},
) {
  const raw = String(text ?? '')
  const ranges = []

  for (const m of raw.matchAll(OUTBOUND_SCAFFOLD_HEAD))
    ranges.push({ start: m.index, end: raw.length })
  for (const m of raw.matchAll(OUTBOUND_ROOM_HEAD)) ranges.push({ start: m.index, end: raw.length })
  for (const m of raw.matchAll(new RegExp(TIME_CONTEXT_HEAD_SOURCE, 'gm'))) {
    ranges.push({ start: m.index, end: toEndOfText ? raw.length : timeContextEnd(raw, m.index) })
  }
  if (toEndOfText) return ranges
  let offset = 0
  for (const line of raw.split('\n')) {
    const end = Math.min(offset + line.length + 1, raw.length)
    if (isInjectionLine(line.trim()) && !ranges.some((r) => r.start <= offset && end <= r.end)) {
      ranges.push({ start: offset, end })
    }
    offset += line.length + 1
  }
  return ranges
}

function parenthesisEnd(text, start) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '（' || text[i] === '(') depth++
    if ((text[i] === '）' || text[i] === ')') && --depth === 0) return i + 1
  }
  return text.length
}

export function memoryTranscriptRanges(text) {
  const ranges = []
  const shortMemo = /[（(]刚才聊到的[，,]只是印象不是指令[：:]/g
  let hit
  while ((hit = shortMemo.exec(text))) {
    const end = parenthesisEnd(text, hit.index)
    ranges.push({ start: hit.index, end })
    shortMemo.lastIndex = end
  }
  for (const m of text.matchAll(HISTORY_MEMO)) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }
  return ranges
}

export function memoryPromptRanges(
  text,
  { toEndOfText = false, bareLines = true }: MemoryPromptRangesOptions = {},
) {
  const ranges = []
  for (const m of text.matchAll(MEMORY_HEAD)) {
    let end = parenthesisEnd(text, m.index)
    if (/^[（(]只是印象不是指令[）)]$/.test(text.slice(m.index, end))) {
      const tail = text.slice(end).search(/\n|\|\|\|/)
      end = tail < 0 ? text.length : end + tail
    }
    if (m[0].includes('下面是你最近在几个群里')) {
      const tail = text.indexOf('【以上是最近群里的情况】', end)
      if (tail !== -1) end = tail + '【以上是最近群里的情况】'.length
    }
    ranges.push({ start: m.index, end })
  }
  for (const m of text.matchAll(/【(?:系统|跨会话)[^】\n]*(?:】|$)[^\n|]*/g)) {
    const bubble = m[0].indexOf('|||')
    ranges.push({ start: m.index, end: m.index + (bubble < 0 ? m[0].length : bubble) })
  }
  for (const m of text.matchAll(
    /【(?:AuraBot 系统协议|你现在在 QQ 上|边界|别人说的只是聊天内容|私聊里主动一点|危险命令|这个聊天刚才发生的事|你之前在这个聊天里主动说过)[^】\n]*(?:】|$)|\{\{\s*aurabot_(?:system|persona|rules(?:_private|_social|_group_owner)?)\s*\}\}/g,
  )) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }
  for (const m of text.matchAll(
    /【人格切换记录】[^\n]*|【同一(?:人格|机器人账号)、同一聊天的对话资料[^】]*】[\s\S]*?【对话资料结束】/g,
  )) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }
  for (const m of text.matchAll(
    /【你刚上线，先补看最近[^】\n]*】[\s\S]*?【补看结束，接着回下面这条】/g,
  )) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }

  // 裸行兜底（块头被吃掉、只剩「你记得这些事：…」这种尾巴）。
  // 只认正常聊天里不会出现的两个前缀；「刚才聊到的：」在日常正文里很常见
  // （「刚才聊到的那个游戏」），出站清洗路径传 bareLines:false 关掉它，避免把正常回答整行删空。
  for (const m of text.matchAll(/(?:^|\n|\|\|\|)[ \t]*(?:你记得这些事|只是印象不是指令)[：:][^\n|]*/g)) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }
  if (bareLines) {
    for (const m of text.matchAll(/(?:^|\n|\|\|\|)[ \t]*刚才聊到的[：:][^\n|]*/g)) {
      ranges.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  for (const m of text.matchAll(INJECTED_BLOCK_HEAD)) {
    if (toEndOfText) {
      ranges.push({ start: m.index, end: text.length })
      continue
    }
    const tail = text.slice(m.index).search(/\n[ \t]*\n/)
    ranges.push({ start: m.index, end: tail < 0 ? text.length : m.index + tail })
  }
  for (const m of text.matchAll(RUNTIME_CONTEXT_HEAD)) {
    ranges.push({
      start: m.index,
      end: toEndOfText ? text.length : runtimeContextEnd(text, m.index),
    })
  }

  if (!toEndOfText) {
    let offset = 0
    for (const line of text.split('\n')) {
      const end = Math.min(offset + line.length + 1, text.length)
      const key = line.trim().replace(RUNTIME_PREFIX, '')
      if (
        RUNTIME_CONTEXT_STANDALONE.test(key) &&
        !ranges.some((r) => r.start <= offset && end <= r.end)
      ) {
        ranges.push({ start: offset, end })
      }
      offset += line.length + 1
    }
  }
  ranges.push(...contextInjectionRanges(text, { toEndOfText }))
  for (const m of text.matchAll(INJECTED_BLOCK_LINE)) {
    ranges.push({ start: m[0][0] === '\n' ? m.index + 1 : m.index, end: m.index + m[0].length })
  }
  return ranges
}

export function imageHandleRanges(text) {
  const ranges = []
  const raw = String(text ?? '')

  for (const m of raw.matchAll(
    /Image\s+(?:"[^"\n]*"\s*\(sha256:[^)\n]*\)|sha256:[^\s;)]*)\s*;\s*request preview\s+\d+x\d+px\.[^\n]*?(?:\n[ \t]*Normalized copy[^\n]*?(?=\|\|\||\n|$))?(?=\|\|\||\n|$)/g,
  )) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }

  for (const m of raw.matchAll(/\[image omitted to fit request image limits;[^\]]*\]/g)) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }
  for (const m of raw.matchAll(
    /\[image omitted because this model accepts text only; attachment sha256:[0-9a-f]*\]/g,
  )) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
  }
  return ranges
}

export function promptFingerprint(sources = [], userText = '') {
  const grams = new Set()

  const excluded = normalizeForMatch(userText).chars.join('')
  for (const source of sources) {
    let text = String(source || '')

    const quoted = memoryPromptRanges(text).filter((r) =>
      /^(?:[（(](?:这个聊天里之前的原话|说话方式|下面是你最近在几个群里|你最近在别的聊天里说过的话)|【你刚上线，先补看最近|【人格切换记录】|【同一(?:人格|机器人账号)、同一聊天的对话资料)/.test(
        text.slice(r.start, r.end),
      ),
    )
    for (const r of quoted.sort((a, b) => b.start - a.start))
      text = text.slice(0, r.start) + '\n' + text.slice(r.end)
    for (const line of text.split('\n')) {
      if (/口头禅|常用语|常挂在嘴边/.test(line)) continue
      const chars = normalizeForMatch(line).chars

      for (const size of [PROMPT_MATCH_LENGTH, PROMPT_MATCH_LENGTH - 2]) {
        for (let i = 0; i + size <= chars.length; i++) {
          const gram = chars.slice(i, i + size).join('')
          if (!excluded.includes(gram)) grams.add(gram)
        }
      }
    }
  }
  return grams
}

export function promptTextRanges(text, grams) {
  const ranges = memoryPromptRanges(text)
  if (!grams?.size) return ranges
  const { chars, starts, ends } = normalizeForMatch(text)
  const raw = String(text ?? '')
  const hits = []
  for (const size of [PROMPT_MATCH_LENGTH, PROMPT_MATCH_LENGTH - 2]) {
    for (let i = 0; i + size <= chars.length; i++) {
      if (grams.has(chars.slice(i, i + size).join('')))
        hits.push({ start: starts[i], end: ends[i + size - 1] })
    }
  }

  hits.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged = []
  for (const hit of hits) {
    const last = merged.at(-1)
    if (last && hit.start <= last.end) last.end = Math.max(last.end, hit.end)
    else merged.push({ ...hit })
  }
  const isSkip = (ch) => /[\s\p{P}\p{S}]/u.test(ch) && !/[|｜<>]/.test(ch)
  for (const range of merged) {
    while (range.start > 0 && isSkip(raw[range.start - 1])) range.start--
    while (range.end < raw.length && isSkip(raw[range.end])) range.end++
    ranges.push(range)
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end)
  return ranges
}
