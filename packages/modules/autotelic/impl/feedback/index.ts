import { appendFileSync } from 'node:fs'
import { readJson, writeJson } from '../../../../../src/core/store/index.ts'

type CreateFeedbackOptions = Partial<
  Record<'file' | 'decisionsFile' | 'settings' | 'now' | 'log', any>
>
type IngestCorrectionOptions = Partial<Record<'at' | 'tags', any>>
type RecordDeliveryOptions = Partial<Record<'id' | 'tag' | 'text' | 'at', any>>
type RecordRoundOptions = Partial<Record<'dead' | 'at', any>>
type RecordStopOptions = Partial<Record<'at', any>>

const HOUR = 3600_000
const DAY = 24 * HOUR

const RESP_LEVELS = Object.freeze(['replied', 'perfunctory', 'ignored'])

const CHILL_DELTA = Object.freeze({ ignored: 1, perfunctory: 0.5, replied: -1 })

const RESUME_SOURCES = Object.freeze(['mention', 'explicit', 'panel'])

const normalize = (raw) => {
  const t = raw && typeof raw === 'object' ? raw : {}
  return {
    suppress: t.suppress && typeof t.suppress === 'object' ? t.suppress : {},
    prefer: t.prefer && typeof t.prefer === 'object' ? t.prefer : {},
    chill: t.chill && typeof t.chill === 'object' ? t.chill : {},
    park: t.park && typeof t.park === 'object' ? t.park : {},
    windows: Array.isArray(t.windows) ? t.windows : [],
    lastSpoke: t.lastSpoke && typeof t.lastSpoke === 'object' ? t.lastSpoke : {},
    rounds: t.rounds && typeof t.rounds === 'object' ? t.rounds : { allDead: 0, stops: 0 },
    breaker:
      t.breaker && typeof t.breaker === 'object'
        ? t.breaker
        : { silentUntil: 0, needsReview: false },
  }
}

export function createFeedback({
  file = '',
  decisionsFile = '',
  settings = () => ({}),
  now = () => Date.now(),
  log,
}: CreateFeedbackOptions = {}) {
  let state = normalize(file ? readJson(file, null) : null)

  const sOf = () => {
    try {
      return settings() || {}
    } catch {
      return {}
    }
  }
  const windowMs = () => {
    const h = Number(sOf().responseWindowHours)
    return (h > 0 ? h : 48) * HOUR
  }
  const halfLifeMs = () => {
    const d = Number(sOf().chillHalfLifeDays)
    return (d > 0 ? d : 14) * DAY
  }
  const parkThreshold = () => {
    const v = Number(sOf().chillParkThreshold)
    return v > 0 ? v : 3
  }
  const parkMs = () => 90 * DAY

  const save = () => {
    if (file) {
      try {
        writeJson(file, state)
      } catch (error) {
        log?.warn?.('反馈表落盘失败：', error?.message)
      }
    }
  }

  function noteDecision(entry) {
    try {
      const line = JSON.stringify({ ts: now(), ...entry })
      if (decisionsFile) appendFileSync(decisionsFile, line + '\n', 'utf8')
    } catch (error) {
      log?.warn?.('decisions 追加失败：', error?.message)
    }
  }

  function decayChill(tag, at = now()) {
    const rec = state.chill[tag]
    if (!rec) return 0
    const dt = at - (rec.at || at)
    const v = dt > HOUR ? rec.value * 0.5 ** (dt / halfLifeMs()) : rec.value
    rec.value = Math.max(0, v)
    rec.at = at
    return rec.value
  }

  function addChill(tag, delta, at = now()) {
    const cur = decayChill(tag, at)
    const value = Math.max(0, cur + delta)
    state.chill[tag] = { value, at }
    if (value >= parkThreshold() && !isParked(tag, at)) {
      state.park[tag] = {
        until: at + parkMs(),
        at,
        why: `冷度 ${Number(value.toFixed(2))} ≥ ${parkThreshold()}，自动 park 90 天`,
      }
      noteDecision({
        kind: 'feedback/park',
        tag,
        chill: Number(value.toFixed(2)),
        until: state.park[tag].until,
      })
    }
    save()
    return value
  }

  const isParked = (tag, at = now()) => {
    const p = state.park[tag]
    return Boolean(p && (p.until || 0) > at)
  }

  function ingestCorrection(text, opts: IngestCorrectionOptions = {}) {
    const t = String(text || '')
    const at = Number(opts.at) || now()
    const tags = Array.isArray(opts.tags) ? opts.tags.filter(Boolean) : []
    const suppressed = []
    const preferred = []
    if (!t.trim() || !tags.length) return { suppressed, preferred }
    const isSuppress = /(别做了|别再做|别再|不要做了|不许做|停止做|stop doing)/i.test(t)
    const isPrefer = /(多干|多做|多来点|继续做|这种很好|很喜欢这种|keep doing|do more)/i.test(t)
    for (const tag of tags) {
      if (isSuppress) {
        state.suppress[tag] = { why: t.slice(0, 120), at }

        state.chill[tag] = { value: Math.max(decayChill(tag, at), parkThreshold()), at }
        state.park[tag] = { until: at + parkMs(), at, why: `主人纠偏抑制：${t.slice(0, 60)}` }
        noteDecision({ kind: 'feedback/suppress', tag, why: t.slice(0, 120) })
        suppressed.push(tag)
      } else if (isPrefer) {
        const rec = state.prefer[tag] || { count: 0, why: '', at }
        rec.count = (rec.count || 0) + 1
        rec.why = t.slice(0, 120)
        rec.at = at
        state.prefer[tag] = rec

        if (state.park[tag]) delete state.park[tag]
        noteDecision({ kind: 'feedback/prefer', tag, why: t.slice(0, 120) })
        preferred.push(tag)
      }
    }
    if (suppressed.length || preferred.length) save()
    return { suppressed, preferred }
  }

  const isSuppressed = (tag) => Boolean(state.suppress[tag])

  function recordDelivery({ id, tag, text = '', at = now() }: RecordDeliveryOptions = {}) {
    if (!id || !tag) return { ok: false }
    state.windows = [
      ...state.windows,
      { id: String(id), tag: String(tag), text: String(text || '').slice(0, 160), at },
    ]
    save()
    return { ok: true }
  }

  function recordResponse(id, level, at = now()) {
    const key = String(id || '')
    const lv = String(level || '').toLowerCase()
    if (!RESP_LEVELS.includes(lv))
      return { ok: false, why: '回应档位必须是 replied/perfunctory/ignored' }
    const w = state.windows.find((x) => x.id === key)
    const tag = w ? w.tag : ''
    if (w) state.windows = state.windows.filter((x) => x.id !== key)
    if (tag) {
      const chill = addChill(tag, CHILL_DELTA[lv], at)
      noteDecision({ kind: 'feedback/response', tag, level: lv, chill: Number(chill.toFixed(2)) })
      return { ok: true, tag, chill: Number(chill.toFixed(2)) }
    }
    save()
    return { ok: true, tag: '', chill: null }
  }

  function tick(at = now()) {
    let expired = 0
    const due = state.windows.filter((w) => at - w.at >= windowMs())
    for (const w of due) {
      recordResponse(w.id, 'ignored', at)
      expired++
    }
    for (const tag of Object.keys(state.chill)) decayChill(tag, at)
    save()
    return { expired }
  }

  function weightOf(tag, at = now()) {
    if (isSuppressed(tag) || isParked(tag, at)) return 0
    const chill = decayChill(tag, at)
    const boost = Math.min(2, 1 + 0.2 * (state.prefer[tag]?.count || 0))
    return Number((0.6 ** chill * boost).toFixed(4))
  }

  const chillOf = (tag, at = now()) => Number(decayChill(tag, at).toFixed(4))
  const parkInfo = (tag) => (state.park[tag] ? { ...state.park[tag] } : null)

  function resume(tag, source, at = now()) {
    if (!RESUME_SOURCES.includes(source))
      return { ok: false, why: '恢复来源必须是 mention/explicit/panel' }
    const wasParked = Boolean(state.park[tag])
    delete state.park[tag]
    if (source === 'panel') {
      delete state.chill[tag]
      delete state.suppress[tag]
    }
    noteDecision({ kind: 'feedback/resume', tag, source, wasParked })
    save()
    return { ok: true, clearedChill: source === 'panel', wasParked }
  }

  function recordSpoke(tag, at = now()) {
    state.lastSpoke[String(tag || '')] = at
    save()
    return { ok: true }
  }

  const lastSpokeOf = (tag) => Number(state.lastSpoke[String(tag || '')] || 0)

  function recordRound({ dead = false, at = now() }: RecordRoundOptions = {}) {
    state.rounds.allDead = dead ? (state.rounds.allDead || 0) + 1 : 0
    return maybeBreak('rounds-all-dead', at)
  }

  function recordStop({ at = now() }: RecordStopOptions = {}) {
    state.rounds.stops = (state.rounds.stops || 0) + 1
    return maybeBreak('stops', at)
  }

  function maybeBreak(reason, at) {
    const hit = state.rounds.allDead >= 3 || state.rounds.stops >= 2
    if (hit) {
      state.breaker = { silentUntil: at + 2 * HOUR, needsReview: true, reason, at }
      state.rounds = { allDead: 0, stops: 0 }
      noteDecision({
        kind: 'feedback/breaker',
        reason,
        silentUntil: state.breaker.silentUntil,
        needsReview: true,
      })
      save()
    }
    return { broken: hit, reason: hit ? reason : '' }
  }

  function isSilent(at = now()) {
    return Boolean(state.breaker?.silentUntil && at < state.breaker.silentUntil)
  }
  // A manual "想一轮" is an explicit request to resume deliberation. It clears
  // the breaker timer but deliberately keeps needsReview for the UI/audit trail.
  function resumeBreaker(at = now()) {
    const previous = { ...state.breaker }
    const resumed = Boolean(previous.silentUntil && at < previous.silentUntil)
    if (resumed) {
      state.breaker.silentUntil = 0
      state.breaker.resumedAt = at
      state.breaker.resumeSource = 'manual'
      noteDecision({ kind: 'feedback/breaker-resume', source: 'manual', previousSilentUntil: previous.silentUntil })
      save()
    }
    return { resumed, breaker: { ...state.breaker } }
  }
  const needsReview = () => Boolean(state.breaker?.needsReview)

  function clearReview() {
    if (state.breaker?.needsReview) {
      state.breaker.needsReview = false
      save()
    }
  }

  function snapshot() {
    return {
      suppress: { ...state.suppress },
      prefer: { ...state.prefer },
      park: { ...state.park },
      windows: state.windows.map((w) => ({ ...w })),
      lastSpoke: { ...state.lastSpoke },
      rounds: { ...state.rounds },
      breaker: { ...state.breaker },
    }
  }

  return {
    ingestCorrection,
    recordDelivery,
    recordResponse,
    tick,
    weightOf,
    chillOf,
    parkInfo,
    isSuppressed,
    resume,
    recordSpoke,
    lastSpokeOf,
    recordRound,
    recordStop,
    isSilent,
    resumeBreaker,
    needsReview,
    clearReview,
    snapshot,

    save,
  }
}

export default createFeedback
