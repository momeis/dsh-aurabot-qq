import type { ReplyElements } from '../../../types/adapter/bot.ts'
import {
  chatRecordRanges,
  contextInjectionRanges,
  currentPromptSources,
  imageHandleRanges,
  memoryPromptRanges,
  memoryTranscriptRanges,
  promptFingerprint,
  promptTextRanges,
} from '../../../security/leak-guard.ts'
import { stripMarkers } from '../context/reply-marker.ts'
import { fenceRanges } from './code-fences.ts'
import { discardedElementRanges } from '../../../core/message/element/parse.ts'
import {
  codeRanges,
  insideCode,
  toolTag,
  toolTextRanges,
  withoutToolRanges,
  mergeRanges,
} from './tool-ranges.ts'
export { codeRanges, insideCode, hasInvalidVoiceMarkup } from './tool-ranges.ts'
export type ToolTextRangesOptions = Partial<Record<'ownerPrivate', any>>
export type CleanOutboundTextOptions = Partial<
  Record<
    | 'warn'
    | 'promptSources'
    | 'fingerprint'
    | 'userText'
    | 'ownerPrivate'
    | 'allowPromptEcho'
    | 'onPromptDecision'
    | 'onRanges',
    any
  >
> & { replyElements?: ReplyElements }

export const SILENCE = '[沉默]'

const padTime = (n: number) => String(n).padStart(2, '0')
const calendarDay = (d: Date) => [d.getFullYear(), padTime(d.getMonth() + 1), padTime(d.getDate())].join('-')

export function clockAt(at = Date.now()) {
  const t = Number(at)
  const date = new Date(Number.isFinite(t) && t > 0 ? t : Date.now())
  return padTime(date.getHours()) + ':' + padTime(date.getMinutes())
}

export function clockLabel(at, now = Date.now()) {
  const t = Number(at)
  const then = new Date(Number.isFinite(t) && t > 0 ? t : now)
  const cur = new Date(now)
  const day = calendarDay(then)
  if (day === calendarDay(cur)) return clockAt(then.getTime())
  const yesterday = new Date(cur)
  yesterday.setDate(cur.getDate() - 1)
  if (day === calendarDay(yesterday))
    return `昨天 ${clockAt(then.getTime())}`
  const sameYear = day.slice(0, 4) === calendarDay(cur).slice(0, 4)
  return `${sameYear ? '' : day.slice(0, 4) + '-'}${day.slice(5)} ${clockAt(then.getTime())}`
}

export function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 $2')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const FAKE_MEDIA_NOUN = '(?:图片|照片|相片|自拍照?|截图|图)'
const FAKE_MEDIA_TAIL = '[\\s，。！!？?、~～…]*$'
const FAKE_MEDIA_SEND = [
  new RegExp(
    '^(?:我|这边|现在)?(?:已经|已|刚刚|刚才|刚|这就|就|先)?' +
      FAKE_MEDIA_NOUN +
      '(?:我)?' +
      '(?:已经|已|刚刚|刚才|刚)?(?:给你)?' +
      '(?:发出(?:出去|过去|给|你|给你)?(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?' +
      '|(?:发|传)出来(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?' +
      '|发送(?:出去|过去|给|你|给你)?(?:了|啦|哦|喔|呀|哈|呢|成功|完毕)?' +
      '|(?:发|传)(?:出去|过去|给你|给|你)(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?' +
      '|(?:发|传)(?:了|啦|哦|喔|呀|哈|呢)(?:出去|过去)?(?:成功|完毕)?' +
      '|(?:发|传)(?:了|啦|哦|喔|呀|哈|呢)?(?:成功|完毕)?)' +
      FAKE_MEDIA_TAIL,
  ),

  new RegExp(
    '^(?:我)?(?:已经|已|刚刚|刚才|刚|这就|就)?(?:给你)?(?:发送|发出|发|传)(?:出去|过去)?' +
      '(?:了|过)(?:一?[张个])?(?:新(?:的)?)?' +
      FAKE_MEDIA_NOUN +
      FAKE_MEDIA_TAIL,
  ),
  new RegExp(
    '^(?:我)?(?:已经|已|刚刚|刚才|刚|这就|就)?(?:给你)?(?:发送|发出|发|传)(?:出去|过去)?' +
      '(?:一?[张个])?(?:新(?:的)?)?' +
      FAKE_MEDIA_NOUN +
      '(?:了|啦|哦|喔|呀)' +
      FAKE_MEDIA_TAIL,
  ),

  new RegExp(
    '^(?:我)?(?:已经|已|刚刚|刚才|刚|这就|就|先)?(?:给你)?(?:发送|发出|发|传)(?:出去|过去)?' +
      '(?:了|过)?(?:一?[张个])?(?:新(?:的)?)?' +
      FAKE_MEDIA_NOUN +
      '(?:给你|给|你)(?:了|啦|哦|喔|呀|哈|呢)?' +
      FAKE_MEDIA_TAIL,
  ),
]

const FAKE_PHOTO_ACTION = new RegExp(
  '^(?:我)?(?:已经|已|刚刚|刚才|刚|又|才|这就|就|先)?' +
    '(?:' +
    '(?:拍照|自拍)(?:了|啦|哦|喔|呀|哈|呢)' +
    '|拍(?:(?:了|过)(?:一?[张个])?(?:新(?:的)?)?(?:的)?' +
    FAKE_MEDIA_NOUN +
    '?' +
    '|(?:一?[张个])(?:新(?:的)?)?(?:的)?' +
    FAKE_MEDIA_NOUN +
    '?' +
    '|(?:新(?:的)?)?(?:的)?' +
    FAKE_MEDIA_NOUN +
    ')' +
    '|照(?:(?:了|好|到|完)(?:一?[张个])?(?:新(?:的)?)?(?:的)?)?' +
    FAKE_MEDIA_NOUN +
    ')' +
    '(?:给你)?(?:了|啦|哦|喔|呀|哈|呢)?' +
    FAKE_MEDIA_TAIL,
)

const FAKE_PHOTO_DONE = new RegExp(
  '^(?:这张|新的)?' +
    FAKE_MEDIA_NOUN +
    '(?:已经|已)?拍(?:好|完|到|了)(?:了|啦|哦|呀)?' +
    FAKE_MEDIA_TAIL,
)

const FAKE_PHOTO_GIVE = new RegExp(
  '^(?:这张|新的)?' +
    FAKE_MEDIA_NOUN +
    '(?:已经|已)?拍(?:给你|给|你)(?:了|啦|哦|喔|呀|哈|呢)?' +
    FAKE_MEDIA_TAIL,
)

const FAKE_MEDIA_BRACKETS = [
  /[（(【]\s*([^（）()【】\n]{1,40}?)\s*[）)】]/gu,
  /\[([^\[\]\n]{1,40}?)\]/gu,
]
const isFakeMediaPhrase = (value) =>
  FAKE_MEDIA_SEND.some((re) => re.test(value)) ||
  FAKE_PHOTO_ACTION.test(value) ||
  FAKE_PHOTO_DONE.test(value) ||
  FAKE_PHOTO_GIVE.test(value)

function fakeMediaActionRanges(raw) {
  const text = String(raw || '')
  if (!text) return []

  const code = [...codeRanges(text), ...fenceRanges(text)]
  const ranges = []
  for (const pattern of FAKE_MEDIA_BRACKETS) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      if (insideCode(code, start, end)) continue
      if (!isFakeMediaPhrase(match[1].trim())) continue
      ranges.push({ start, end })
    }
  }
  return ranges
}

const SPECIAL_TOKEN = /<\/?[｜|]{1,2}\s*[A-Za-z_]+\s*[｜|]{1,2}[^<>]*>/g
const CONTEXT_REF = '(?:m0\\d{3,5}|m[1-9]\\d{4,6})[a-z]{0,2}'
const REF_AT_HEAD = new RegExp(`^[ \\t]*(?:${CONTEXT_REF})[ \\t]*[，,：:、]?[ \\t]*`)
const REF_INLINE = new RegExp(`(?<![A-Za-z0-9])(?:${CONTEXT_REF})(?![A-Za-z0-9])`, 'g')
const REF_IN_BAD_TAG = new RegExp(`<reply\\s*[:：]\\s*(?:${CONTEXT_REF})\\s*>`, 'gi')

export function stripModelArtifacts(text, preserveSpacing = false) {
  const cleaned = String(text || '')
    .replace(SPECIAL_TOKEN, '')
    .replace(REF_IN_BAD_TAG, '')
    .split('\n')
    .map((line) => line.replace(REF_AT_HEAD, '').replace(REF_INLINE, ''))
    .join('\n')
  return preserveSpacing
    ? cleaned
    : cleaned
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

const SILENCE_MARK_SOURCE = '\\[沉默\\]|［沉默］|\\(沉默\\)|（沉默）'

// 同族还有 <system-reminder>…</system-reminder> 与 <acp_xxx>（harness 的工具/注入外壳），
// 2026-12-12 出站里出现过 `<acp_status">` 原样发出，一并按同一规则剥掉。
const STATE_TAG = /<\/?\s*(?:state|system-reminder|acp_[a-z0-9_]+)(?=[\s/>"])[^<>]*>/gi

function stateTagRanges(raw) {
  const code = codeRanges(raw)
  const tokens = []
  for (const m of raw.matchAll(STATE_TAG)) {
    if (insideCode(code, m.index, m.index + m[0].length)) continue
    tokens.push({
      start: m.index,
      end: m.index + m[0].length,
      closing: /^<\s*\//.test(m[0]),
      selfClose: /\/\s*>$/.test(m[0]),
    })
  }
  const ranges = []
  const stack = []
  for (const t of tokens) {
    if (t.closing) {
      const open = stack.pop()
      ranges.push({ start: open ? open.start : t.start, end: t.end })
    } else if (t.selfClose) {
      ranges.push({ start: t.start, end: t.end })
    } else {
      stack.push(t)
    }
  }
  for (const open of stack) ranges.push({ start: open.start, end: open.end })
  return ranges
}

const SILENCE_MARK = new RegExp(SILENCE_MARK_SOURCE, 'g')

const SILENCE_MARK_WITH_SPACE = new RegExp(`[ \\t]*(?:${SILENCE_MARK_SOURCE})[ \\t]*`, 'g')
export function isSilence(text) {
  const t = String(text || '').trim()
  if (t === '') return true
  SILENCE_MARK.lastIndex = 0
  if (!SILENCE_MARK.test(t)) return false
  SILENCE_MARK.lastIndex = 0
  return t.replace(SILENCE_MARK, '').replace(/[\s\p{P}]/gu, '') === ''
}

export function tidyPunctuation(text) {
  const raw = String(text || '')
  const tidy = (chunk) => chunk.replace(/([。！？…]+)[ \t]*[，,]+/g, '$1')
  const code = codeRanges(raw)
  if (!code.length) return tidy(raw)
  let out = ''
  let last = 0
  for (const range of code) {
    out += tidy(raw.slice(last, range.start)) + raw.slice(range.start, range.end)
    last = range.end
  }
  return out + tidy(raw.slice(last))
}

export function stripSilenceMarks(text) {
  return String(text || '').replace(SILENCE_MARK_WITH_SPACE, '')
}

function silenceMarkRanges(text) {
  const ranges = []
  const re = new RegExp(SILENCE_MARK_WITH_SPACE.source, 'g')
  for (const m of String(text || '').matchAll(re))
    ranges.push({ start: m.index, end: m.index + m[0].length })
  return ranges
}

// 2026-12-08 补：「内部备忘」也是模型自己起的头名，之前不在白名单，块首那行会整行漏出去，
// 正文只剩后面的【目的】…被删——结果是对方看见「【内部备忘】末尾重复了…」这一句。
const MEMO_HEADER = /[【\[]\s*(?:内部备忘|目的|需求|情绪|感受|类型|状态|待续|持续)\s*[】\]]/g

function memoLeakRanges(raw) {
  const text = String(raw || '')
  const hits = []
  for (const m of text.matchAll(MEMO_HEADER))
    hits.push({ start: m.index, end: m.index + m[0].length })
  if (hits.length < 2) return []
  return [{ start: hits[0].start, end: text.length }]
}

// 相邻重复行（2026-12-08 实测两轮：同一个整句连着写了两遍，对方直接问「怎么回事」）。
// 判据保守，宁可漏：
//   · 整行 trim 后**完全相同**才动手，近似不算；
//   · 长度 ≥ 8 个字符——「好」「嗯嗯」这类短句重复是语气，不是病；
//   · 行里必须含文字或数字，纯标点/纯符号不算句子；
//   · 只删后一行（连同它前面的换行），前一行留原样。
const DUP_MIN_LEN = 8

/** 收集相邻重复行的删除区间。 */
export function dupLineRanges(raw) {
  const text = String(raw || '')
  const lines = []
  let pos = 0
  for (const piece of text.split('\n')) {
    lines.push({ start: pos, end: pos + piece.length, text: piece })
    pos += piece.length + 1
  }
  const ranges = []
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1].text.trim()
    const cur = lines[i].text.trim()
    if (!prev || prev !== cur) continue
    if (prev.length < DUP_MIN_LEN) continue
    if (!/[\p{L}\p{N}]/u.test(prev)) continue
    const from =
      lines[i].start > 0 && text[lines[i].start - 1] === '\n' ? lines[i].start - 1 : lines[i].start
    ranges.push({ start: from, end: lines[i].end })
  }
  return ranges
}

const ACP_NAME = /acp(?=[\s/>])/i

const ACP_PAIRED = /<\s*acp\b[^<>]*>\s*m\d{1,8}\s*(?:<\s*\/\s*acp\s*>)?[ \t]*\r?\n?/gi

const ACP_TAG = /<\s*\/?\s*acp(?=[\s/>])[^<>]*>/gi

const ACP_ATTR_TAIL =
  /(?:^|[\s(【\[])(?:=\s*"[^"]*"\s*)?(?:(?:tokens|type|time)\s*=\s*"[^"]*"\s*)+>>?/gi

const ACP_TIME_TAIL = /(?:^|[\s(【\[])\d{1,4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s*">/g

export function hasSuspectTagShape(text) {
  const s = String(text || '').replace(/<quote\s+id=["']-?\d+["']\s*\/>/g, '')
  return (
    /<\s*\/?\s*[A-Za-z][\w:-]*\s+[\w:-]+\s*=/i.test(s) || /=\s*"[^"]*"\s+[\w:-]+\s*=\s*"/i.test(s)
  )
}

function acpLeakRanges(raw) {
  const text = String(raw || '')
  if (!text) return []
  const code = codeRanges(text)

  const tagSpans = [...text.matchAll(/<[^<>]*>/g)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }))
  const inTag = (start, end) => tagSpans.some((t) => start >= t.start && end <= t.end)
  const out = []
  const push = (start, end) => {
    if (end <= start) return
    if (insideCode(code, start, end)) return
    out.push({ start, end })
  }

  for (const m of text.matchAll(ACP_PAIRED)) push(m.index, m.index + m[0].length)
  for (const m of text.matchAll(ACP_TAG)) push(m.index, m.index + m[0].length)

  for (const re of [ACP_ATTR_TAIL, ACP_TIME_TAIL]) {
    for (const m of text.matchAll(re)) {
      const lead = /^[\s(【\[]/.exec(m[0])
      const start = m.index + (lead ? lead[0].length : 0)
      const end = m.index + m[0].length
      if (inTag(start, end)) continue
      push(start, end)
    }
  }
  return out
}

export function hasAcpResidue(text) {
  return acpLeakRanges(text).length > 0
}

export function stripAcpLeak(text) {
  const raw = String(text || '')
  if (!raw) return raw
  const ranges = acpLeakRanges(raw)
  if (!ranges.length) return raw
  return withoutToolRanges(raw, mergeRanges(ranges)).trim()
}

const ZERO_WIDTH_CHARS = new Set(['\u200B', '\u200C', '\u200D', '\uFEFF', '\u2060'])
export const stripZeroWidth = (s) => {
  let out = ''
  for (const ch of String(s || '')) if (!ZERO_WIDTH_CHARS.has(ch)) out += ch
  return out
}
export const FULLWIDTH = (s) =>
  String(s || '').replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

export const EXPLAIN_CONTEXT =
  /(?:例如|比如|示例|例子|举例|解释|说明|格式|写法|怎么写|怎样写|如何写|这样写|这么写|写成|教我|模板|代码如下|代码块|演示|demo|example|提示词|标签)/i
export const PROTO_ATTRS =
  /^(?:name|arguments?|input|id|callid|type|function|parameters?|parameter|prompt|content|text|json|args|new|old|value|tool|query|q)$/
export const PROTO_NAMES = [
  'functioncalls',
  'functioncall',
  'toolcalls',
  'toolcall',
  'tooloutputs',
  'tooloutput',
  'toolsection',
  'tooluse',
  'parameter',
  'parameters',
  'invoke',
  'calls',
  'call',
  'prompt',
  'outputs',
  'output',
  'results',
  'result',
  'observations',
  'observation',
]

export function stripToolText(text) {
  const raw = String(text || '')
  return withoutToolRanges(raw, toolTextRanges(raw))
}

function visibleContent(text) {
  const content = stripMarkdown(text)
    .replace(/<\/?(?:voice|reply|at|poke|sticker|face|state)\b[^>]*>/gi, '')
    .replace(/[@＠][^\s@＠<>|｜]+/g, '')
    .replace(/\|\|\|/g, '')
    .trim()
  return isSilence(content) ? '' : content.replace(/^[\s\p{P}]*|[\s\p{P}]*$/gu, '').trim()
}

const modelElements = new Set([
  'text',
  'at',
  'image',
  'img',
  'voice',
  'audio',
  'video',
  'file',
  'sticker',
  'quote',
  'reply',
  'forward',
  'message',
  'author',
  'br',
  'translatevoice',
  'sharp',
  'emoji',
  'a',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'ins',
  's',
  'del',
  'spl',
  'code',
  'sup',
  'sub',
  'p',
  'button',
])

export function acceptsReplyElement(type: string, declared?: ReplyElements): boolean {
  return modelElements.has(type) || Boolean(declared && Object.hasOwn(declared, type))
}

const retiredFaceTag = /<\/?face(?:[:：\s][^<>]*)?\/?\s*>/gi

export function stripRetiredFaces(text: string): string {
  if (!/<\/?face/i.test(text)) return text
  const code = codeRanges(text)
  return text.replace(retiredFaceTag, (tag, start) =>
    insideCode(code, start, start + tag.length) ? tag : '',
  )
}

function outboundMarkupRanges(raw: string, toolRanges, replyElements?: ReplyElements) {
  if (!raw.includes('<')) return []
  const protectedRanges = [...codeRanges(raw), ...toolRanges]

  for (const m of raw.matchAll(retiredFaceTag))
    protectedRanges.push({ start: m.index, end: m.index + m[0].length })

  const controls = /<(?:at|reply|sticker)[:：][^<>]+>|<\/sticker\s*>/gi
  for (const m of raw.matchAll(controls))
    protectedRanges.push({ start: m.index, end: m.index + m[0].length })
  const ranges = mergeRanges(protectedRanges)
  let cursor = 0,
    masked = ''
  for (const range of ranges) {
    masked += raw.slice(cursor, range.start) + ' '.repeat(range.end - range.start)
    cursor = range.end
  }
  const source = masked + raw.slice(cursor)
  const discarded = discardedElementRanges(source, (type) =>
    acceptsReplyElement(type, replyElements),
  )
  for (const m of source.matchAll(/<\s+\/\s*[\w:-]+\s*>/g))
    discarded.push({ start: m.index, end: m.index + m[0].length })
  return discarded
}

function promptMatchText(text: string) {
  if (!/<sticker\s/i.test(text)) return text
  const code = codeRanges(text)
  return text.replace(/<sticker\s+id\s*=\s*(["'])[a-f\d]{32}\1\s*\/>/gi, (tag, _, start) =>
    insideCode(code, start, start + tag.length) ? tag : '|'.repeat(tag.length),
  )
}

export function cleanOutboundText(
  text,
  {
    warn,
    promptSources,
    fingerprint,
    userText,
    ownerPrivate = false,
    allowPromptEcho = false,
    onPromptDecision,
    onRanges,
    replyElements,
  }: CleanOutboundTextOptions = {},
) {
  const active = currentPromptSources()
  const sources = promptSources ?? [
    ...(active?.system.values() || []),
    active?.context || '',
    ...(active?.memory || []),
  ]
  const raw = String(text || '')

  const mediaCuts = fakeMediaActionRanges(raw)

  const toolRanges = toolTextRanges(raw, { ownerPrivate })
  const contextRanges = contextInjectionRanges(raw)

  const silence = silenceMarkRanges(raw)
  const stateRanges = stateTagRanges(raw)

  const recordRanges = [...chatRecordRanges(raw), ...memoryTranscriptRanges(raw)]
  // 记忆摘录/人物印象这类注入块（「你记得这些事」「你最近在别的聊天里说过的话」…）不是正文，
  // 也不能蹭主人私聊的复读豁免：那段豁免是为了让主人问设定时能看到完整回答，
  // 结果模型把记忆块一起复读出来时，只要正文还有一句人话就整块放行（2026-12-12 实测连发四条）。
  // 这里和工具调用、伪造记录一起进必删区间。
  // 注：V2 上游测试明确要求裸行「刚才聊到的：…」也删除，这里沿用 bareLines 默认 true。
  const memoryRanges = memoryPromptRanges(raw)
  const memoRanges = memoLeakRanges(raw)
  // 同一句连写两遍：生成层的毛病，出站这层兜掉重复的那一行。
  const dupRanges = dupLineRanges(raw)

  const acpRanges = acpLeakRanges(raw)

  const imageRanges = imageHandleRanges(raw)
  const markupCuts = outboundMarkupRanges(raw, toolRanges, replyElements)
  const noiseCount =
    toolRanges.length +
    contextRanges.length +
    markupCuts.length +
    acpRanges.length +
    imageRanges.length
  const tools = [
    ...toolRanges,
    ...contextRanges,
    ...silence,
    ...stateRanges,
    ...recordRanges,
    ...memoryRanges,
    ...memoRanges,
    ...dupRanges,
    ...acpRanges,
    ...imageRanges,
  ].sort((a, b) => a.start - b.start || b.end - a.end)
  const baseRanges = mergeRanges([...tools, ...markupCuts, ...mediaCuts])
  const toolClean = withoutToolRanges(raw, baseRanges)
  const prompts = (
    allowPromptEcho
      ? []
      : promptTextRanges(
          promptMatchText(toolClean),
          fingerprint || promptFingerprint(sources, userText ?? active?.userText ?? ''),
        )
  ).sort((a, b) => a.start - b.start || b.end - a.end)
  const promptClean = withoutToolRanges(toolClean, prompts)

  const removePrompts = prompts.length && (!ownerPrivate || isSilence(visibleContent(promptClean)))
  onPromptDecision?.(Boolean(ownerPrivate && prompts.length && !removePrompts))
  let ranges = baseRanges
  if (removePrompts) {
    const offsets = []
    let r = 0
    for (let i = 0; i < raw.length; i++) {
      while (r < baseRanges.length && baseRanges[r].end <= i) r++
      if (r < baseRanges.length && baseRanges[r].start <= i) continue
      offsets.push(i)
    }
    ranges = mergeRanges([
      ...baseRanges,
      ...prompts.map((p) => ({ start: offsets[p.start], end: offsets[p.end - 1] + 1 })),
    ])
  }
  let clean = withoutToolRanges(raw, ranges)

  const fakeMediaOnly =
    mediaCuts.length > 0 && isSilence(visibleContent(withoutToolRanges(raw, mediaCuts)))
  if ((noiseCount > 0 || removePrompts || fakeMediaOnly) && isSilence(visibleContent(clean))) {
    warn?.(
      removePrompts
        ? '模型输出整段都是提示词复读，已拦下并按沉默处理'
        : fakeMediaOnly
          ? '模型输出整段都是假媒体动作，已拦下并按沉默处理'
          : '模型输出整段都是工具调用文字，已拦下并按沉默处理',
    )
    clean = ''
  }
  onRanges?.(ranges)

  return stripMarkers(clean)
}

export const MAX_OUTBOUND_CHARS = 1500

const isElementPart = (part) => Boolean(part?.attrs) && !part.data
const partText = (part) =>
  String((isElementPart(part) ? part.attrs.content : part.data?.text) ?? '')
const withPartText = (part, text) =>
  isElementPart(part)
    ? { ...part, attrs: { ...part.attrs, content: text } }
    : { ...part, data: { ...part.data, text } }

export function capOutboundSegments(message, max = MAX_OUTBOUND_CHARS) {
  const total = message
    .filter((part) => part.type === 'text')
    .reduce((n, part) => n + partText(part).length, 0)
  if (total <= max) return { message, trimmed: false, total }
  let left = max
  const out = []
  for (const part of message) {
    if (part.type !== 'text') {
      out.push(part)
      continue
    }
    if (left <= 0) continue
    const keep = partText(part).slice(0, left)
    left -= keep.length
    if (keep) out.push(withPartText(part, keep))
  }
  if (!out.some((part) => part.type === 'text')) return { message: [], trimmed: true, total }
  return { message: out, trimmed: true, total }
}

export function cleanOutboundSegments(message, options) {
  if (!message.some((part) => part.type === 'text')) return message
  let raw = ''
  const spans = []
  let prevText = false
  for (const part of message) {
    if (part.type !== 'text') {
      prevText = false
      continue
    }
    if (raw && !prevText) raw += '\n'
    const begin = raw.length
    raw += partText(part)
    spans.push({ start: begin, end: raw.length })
    prevText = true
  }
  let ranges
  const clean = cleanOutboundText(raw, {
    ...options,
    onRanges: (value) => {
      ranges = value
    },
  })
  if (clean === raw) return message
  const result = []
  let spanIndex = 0
  for (const part of message) {
    if (part.type !== 'text') {
      result.push(part)
      continue
    }
    const span = spans[spanIndex++]
    const value = clean ? withoutToolRanges(raw, ranges, span.start, span.end) : ''
    if (value) result.push(withPartText(part, value))
  }
  return result.some((part) =>
    part.type === 'text' ? partText(part).trim() : !['reply', 'quote', 'at'].includes(part.type),
  )
    ? result
    : []
}
