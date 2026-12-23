import { tokenSet } from '../engine/plan/materials.ts'

const closeTopic =
  /(?:不想|不要|不用|不必|别再?|不再|先不)(?:跟我|和我)?(?:再)?(?:说|讲|聊|谈|提|问)|不(?:聊|谈|说)(?:这个|这件事)?了|(?:说|聊|谈)到这里|换个话题/
const reportedOutcome =
  /(?:很|挺|蛮|非常|特别|一切|比较)顺利|(?:已经|终于)(?:结束|通过|完成|取消)|(?:通过|结束|取消|完成|落选|过关|搞定)了|(?:有|出了)结果了/
const stillOpen = /[?？]|如果|希望|但|不过|不知道|还没|不太|并不|仍然|担心|紧张/
const pointsBack = /这(?:个|事|件事|话题)|刚才的/
const common = new Set([
  '今天',
  '明天',
  '昨天',
  '现在',
  '刚刚',
  '刚才',
  '这个',
  '那个',
  '事情',
  '后来',
  '一下',
  '有点',
  '已经',
  '怎么',
  '时候',
  '主人',
  '自己',
  '想问',
  '知道',
  '还是',
  '就是',
  '这件',
  '件事',
  '好了',
  '感觉',
  '关于',
  '再说',
  '我们',
  '我的',
  '你的',
  '他的',
  '第一',
  '一次',
  '一个',
  '真的',
  '有个',
  '这次',
  '有些',
])

export function followUpStatus(
  lines: { at?: number; role: string; text: string }[],
  topic: string,
  origin: number,
  now = Date.now(),
) {
  if (!topic) return

  const subjectWords = (text: string) =>
    tokenSet(text.replace(/想知道|怎么样|怎么了|结果|顺利|情况|近况|感受|有没有|还好吗/g, ' '))
  const words = subjectWords(topic)
  const related = (text: string) =>
    [...subjectWords(text)].some((word) => !common.has(word) && words.has(word))
  let status: 'declined' | 'answered' | 'asked' | undefined
  for (const [i, line] of lines.entries()) {
    if (!line.at || line.at < origin || line.at > now) continue
    if (
      line.role === 'assistant' &&
      related(line.text) &&
      /[？?]|怎么样|如何|顺利吗/.test(line.text)
    ) {
      status ??= 'asked'
      continue
    }
    if (line.role !== 'user') continue
    if (closeTopic.test(line.text)) {
      if (
        /今天/.test(line.text) &&
        new Date(line.at).toDateString() !== new Date(now).toDateString()
      )
        continue
      const previous = lines[i - 1]
      if (related(line.text) || (pointsBack.test(line.text) && previous && related(previous.text)))
        status = 'declined'
    } else if (related(line.text)) {
      if (reportedOutcome.test(line.text) && !stillOpen.test(line.text)) status ??= 'answered'
      else status = undefined
    }
  }
  return status
}

type SocialLine = { at?: number; role: string; text: string }

const greeting =
  /^\s*(?:主人[，,、～~ ]*)?(?:(?:早上好|早安|早[呀啊哇喵])(?:[呀啊喵哦哇啦]*)(?=$|[～~！!，,。. …\s])|早(?=[～~！!。. …\s]*$))[～~！!，,。. …\s]*/u
function withoutGreeting(input: string): string {
  let rest = input

  while (rest) {
    const frame = /^(\s*<message>)([\s\S]*?)(<\/message>)/i.exec(rest)
    const body = frame?.[2] ?? rest
    const match = greeting.exec(body)
    if (!match) return rest
    const kept = body.slice(match[0].length)
    if (!frame) return kept
    const after = rest.slice(frame[0].length)
    if (kept) return frame[1] + kept + frame[3] + after
    rest = after.trimStart()
  }
  return ''
}

export function greetedToday(
  lines: SocialLine[],
  scheduledAt: number,
  now: number,
  lastInbound = 0,
) {
  const start = new Date(scheduledAt)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  const within = (at: number) => at >= start.getTime() && at < end.getTime() && at <= now
  return (
    within(lastInbound) ||
    lines.some(
      (line) =>
        within(line.at ?? 0) &&
        (line.role === 'user' ||
          (line.role === 'assistant' && greeting.test(line.text.replace(/<[^>]+>/g, '')))),
    )
  )
}

export function contactHint(lines: SocialLine[], now: number, lastInbound = 0, interval = 40 * 60_000, lastSent = 0) {
  const latest = (role: string, at: number) => lines.reduce((time, line) =>
    line.role === role && line.at && line.at <= now ? Math.max(time, line.at) : time, at)
  const user = latest('user', lastInbound)
  const assistant = latest('assistant', lastSent)
  const elapsed = now - Math.max(user, assistant)
  const hints = []
  if (elapsed >= 0 && elapsed < interval) {
    const minutes = Math.floor(elapsed / 60_000)
    hints.push((minutes ? minutes + ' 分钟前' : '刚刚') + '已经聊过，建议本次不要再次主动打扰。')
  } else if (greetedToday(lines, now, now, user)) hints.push('今天已经联系过，建议避免重复寒暄。')
  if (assistant > user) hints.push('上一条消息还没有收到回复，避免连续催促。')
  if (hints.length) hints.push('以上只是建议，请结合人格、约定和最新对话自行决定是否开口。')
  return hints.join('')
}

export function pendingSocialText(
  lines: SocialLine[],
  text: string,
  origin = 0,
  now = Date.now(),
  lastInbound = 0,
) {
  const remaining = greetedToday(lines, now, now, lastInbound)
    ? withoutGreeting(text)
    : text
  if (!remaining) return ''
  const status = followUpStatus(lines, remaining, origin, now)
  if (status === 'declined' || (origin && (status === 'answered' || status === 'asked'))) return ''
  return remaining
}

const uncertain = /[?？]|吗|了没|了嘛|了么|如果|假如|要是|没|未完成|不确定|等会|准备|打算|别忘|记得提醒|昨天|明天|他说|她说|别人|同事|朋友|群友|[“「]|(?:他|她)已/
const completed = /打完卡了?|卡打完了?|打过卡了?|打卡(?:了|成功|完毕)|已(?:经)?打卡|签到了|已签到|已(?:经)?.{0,8}(?:完成|搞定|做完)|(?:搞定|完成|做完)了/
const cancelled = /(?:不用|不必|别|取消|停止)(?:再)?(?:提醒|监督|催)|(?:提醒|监督).{0,5}取消/
function subjects(text: string) {
  return tokenSet(text
    .replace(/(?:提醒|记得|监督|已经|主人|明早|明天|今天|早上|上午|下午|晚上|一下|千万|不要|别忘|完成|按时)/g, ' ')
    .replace(/打完卡|打了卡|打过卡|卡打完/g, '打卡'))
}

export function commitmentStatus(lines: SocialLine[], note: string, start: number, now: number, evidence = '') {
  const target = subjects(note)
  let reminderAt = 0
  let count = 0
  const matches = (text: string) => [...subjects(text)].some(word => !common.has(word) && target.has(word))
  const history = lines.filter(line => line.at && line.at >= start && line.at <= now)
  for (const [index, line] of history.entries()) {
    if (!line.at) continue
    const text = line.text.trim()
    const relevant = matches(text)
    if (line.role === 'user') {
      if (uncertain.test(text)) continue
      if (relevant && cancelled.test(text)) return { done: '主人取消', count, reminderAt }
      if (text.split(/[，,。！!；]/).some(part => matches(part) && completed.test(part)))
        return { done: '主人已确认完成', count, reminderAt }
      const reply = history[index - 1]
      if (evidence && text === evidence && (relevant || (reply?.role === 'assistant' &&
          matches(reply.text) && /^(?:我)?(?:已经|已)?(?:好了|弄完|办妥|搞定|完成|做完|成功)了?[啦哦嗯!。！]?$/.test(text))) &&
          (completed.test(text) || /好了|弄完|办妥|搞定|已.{1,10}了|完毕|成功/.test(text)))
        return { done: '主人已确认完成', count, reminderAt }
    } else if (line.role === 'assistant' && relevant &&
        /记得|别忘|快去|该去|该.{0,5}了|赶紧|提醒你|不要忘记|现在去|打卡了吗|打卡了没/.test(text) &&
        !/待会|到时|稍后|我会|明天|再提醒|晚点|我记得|你说/.test(text)) {
      count++
      reminderAt = Math.max(reminderAt, line.at)
    }
  }
  return { done: '', count, reminderAt }
}
