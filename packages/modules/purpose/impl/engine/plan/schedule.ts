import {
  clockText,
  parseClock,
  inQuietHours,
  quietEndAfter,
  nextDayStartAfter,
  normalizeCounts,
  normalizeReplyHours,
  bestReplyHourShift,
} from '../../../../../../src/core/support/time/clock.ts'
export { clockText, parseClock, inQuietHours, quietEndAfter, nextDayStartAfter, bestReplyHourShift }

import {
  DEFAULT_EMOTIONS,
  emotionLabels,
  emotionProfiles,
  profileOf,
  resolveEmotion,
} from '../../../../../../src/persona/emotions.ts'
import {
  PURPOSE_STATE_VERSION,
  FOLLOW_UP_WEIGHT,
  DEFAULT_PURPOSE_CONFIG,
  MINUTE,
  HOUR,
  DAY,
  isPlainObject,
  clampInt,
  clip,
  redactNumbers,
} from '../state/types.ts'
import type {
  PurposeConfigShape,
  NormalizePurposeConfigOptions,
  EnsurePurposeScheduleOptions,
  BestReplyHourShiftOptions,
  BestReplyWeekdayShiftOptions,
  PlanNextFireOptions,
  EvaluatePurposeTickOptions,
  MarkPurposeDeliveredOptions,
  MarkPurposeSkipOptions,
  ApplyPurposeOutcomeOptions,
  PrunePurposeStateOptions,
  CollectMaterialsOptions,
  DeriveDrivesOptions,
  AppraiseMaterialOptions,
  SatisfyDrivesOptions,
  NormalizeMoodsOptions,
  DeriveMoodsOptions,
  AnalyzeEventOptions,
  MakeGoalOptions,
  HypothesesForEventOptions,
  MergeGoalOptions,
  PersonaGoalSpecOptions,
  FormGoalHypothesesOptions,
  ActionForNeedOptions,
  IntentForNeedOptions,
  MinePurposeSeedsOptions,
  AddOptions,
  SelectPurposeOptions,
  BuildPurposePromptOptions,
  ParseFeelingsOptions,
  AddPendingPurposeOptions,
  SummarizePurposeStateOptions,
} from '../state/types.ts'
import { clamp01 } from '../goal/goals.ts'
import { DEFAULT_DRIVES } from '../state/drives.ts'
import { PURPOSE_NEEDS } from '../state/drives.ts'
import { GOAL_OWNERS } from '../state/drives.ts'
import { hashId } from './materials.ts'
import { normalizeDrives } from '../state/drives.ts'
import { normalizeMoods } from '../state/drives.ts'
import { normalizeGoals } from '../goal/goals.ts'
import { updateObservations } from '../goal/goals.ts'
import { satisfyDrives } from '../state/drives.ts'
import { applyFeelingDeltas } from '../reply/prompt.ts'
import { addPendingPurpose } from '../reply/prompt.ts'
import { resolvePendingPurpose } from '../reply/prompt.ts'

export function localDateKey(at = Date.now()) {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function normalizePurposeConfig(
  input: Record<string, any> = {},
  { ownerQQ = '' }: NormalizePurposeConfigOptions = {},
) {
  const src = isPlainObject(input) ? input : {}
  const fallbackOwner = String(ownerQQ ?? '')
    .replace(/[^\d]/g, '')
    .slice(0, 12)
  const rawOwner = String(src.ownerUin ?? '')
    .replace(/[^\d]/g, '')
    .slice(0, 12)
  const gapMinMs = clampInt(src.gapMinMs, DEFAULT_PURPOSE_CONFIG.gapMinMs, 5 * MINUTE, 24 * HOUR)
  const gapMaxMs = clampInt(
    src.gapMaxMs,
    Math.max(gapMinMs, DEFAULT_PURPOSE_CONFIG.gapMaxMs),
    gapMinMs,
    24 * HOUR,
  )
  return {
    enabled: src.enabled !== false,
    ownerUin: rawOwner || fallbackOwner,
    gapMinMs,
    gapMaxMs,
    initialDelayMinMs: clampInt(
      src.initialDelayMinMs,
      DEFAULT_PURPOSE_CONFIG.initialDelayMinMs,
      MINUTE,
      12 * HOUR,
    ),

    dailyMax: clampInt(src.dailyMax, DEFAULT_PURPOSE_CONFIG.dailyMax, 0, 24),
    quietStart: parseClock(src.quietStart, DEFAULT_PURPOSE_CONFIG.quietStart).text,
    quietEnd: parseClock(src.quietEnd, DEFAULT_PURPOSE_CONFIG.quietEnd).text,
    idleThresholdMs: clampInt(
      src.idleThresholdMs,
      DEFAULT_PURPOSE_CONFIG.idleThresholdMs,
      0,
      12 * HOUR,
    ),
    materialWindowHours: clampInt(
      src.materialWindowHours,
      DEFAULT_PURPOSE_CONFIG.materialWindowHours,
      1,
      24 * 14,
    ),
    feedWindowDays: clampInt(src.feedWindowDays, DEFAULT_PURPOSE_CONFIG.feedWindowDays, 1, 60),
    maxMaterials: clampInt(src.maxMaterials, DEFAULT_PURPOSE_CONFIG.maxMaterials, 6, 80),
    minMaterials: clampInt(src.minMaterials, DEFAULT_PURPOSE_CONFIG.minMaterials, 0, 20),
    retryMs: clampInt(src.retryMs, DEFAULT_PURPOSE_CONFIG.retryMs, MINUTE, 6 * HOUR),
    maxAttempts: clampInt(src.maxAttempts, DEFAULT_PURPOSE_CONFIG.maxAttempts, 1, 10),
    historyLimit: clampInt(src.historyLimit, DEFAULT_PURPOSE_CONFIG.historyLimit, 10, 200),
    pendingTtlDays: clampInt(src.pendingTtlDays, DEFAULT_PURPOSE_CONFIG.pendingTtlDays, 1, 90),
    maxCandidates: clampInt(src.maxCandidates, DEFAULT_PURPOSE_CONFIG.maxCandidates, 3, 10),
    promptMaxChars: clampInt(
      src.promptMaxChars,
      DEFAULT_PURPOSE_CONFIG.promptMaxChars,
      4000,
      30000,
    ),
    pendingShareProbability: clamp01(
      src.pendingShareProbability,
      DEFAULT_PURPOSE_CONFIG.pendingShareProbability,
    ),
    lonelyEmotionWeight: Math.min(
      2,
      Math.max(1, Number(src.lonelyEmotionWeight) || DEFAULT_PURPOSE_CONFIG.lonelyEmotionWeight),
    ),
    enviousEmotionWeight: Math.min(
      2,
      Math.max(1, Number(src.enviousEmotionWeight) || DEFAULT_PURPOSE_CONFIG.enviousEmotionWeight),
    ),
    needRepeatPenalty: Math.min(
      1,
      Math.max(0.3, Number(src.needRepeatPenalty) || DEFAULT_PURPOSE_CONFIG.needRepeatPenalty),
    ),
    needRepeatPenalty2: Math.min(
      1,
      Math.max(0.3, Number(src.needRepeatPenalty2) || DEFAULT_PURPOSE_CONFIG.needRepeatPenalty2),
    ),
    driveHalfLifeHours: clampInt(
      src.driveHalfLifeHours,
      DEFAULT_PURPOSE_CONFIG.driveHalfLifeHours,
      1,
      72,
    ),
    riskScale: Math.min(2, Math.max(0.3, Number(src.riskScale) || 1)),
  }
}

export function createPurposeState(now = Date.now()) {
  return {
    version: PURPOSE_STATE_VERSION,
    day: localDateKey(now),
    countToday: 0,
    socialDay: '',
    lastInboundAt: 0,
    lastRunAt: 0,
    lastAttemptAt: 0,
    lastSentAt: 0,
    lastOutcome: '',
    lastPurpose: '',
    lastText: '',
    nextFireAt: 0,
    attempts: 0,

    drives: { ...DEFAULT_DRIVES },
    drivesAt: now,

    replyHours: new Array(24).fill(0),
    replyWeekday: new Array(7).fill(0),
    replyHoursSeen: [],

    needFeedback: {},
    lastEmotion: '',
    lastEmotionText: '',

    moods: {},
    moodsAt: 0,
    moodsMigratedAt: 0,
    lastGoalId: '',

    lastMaterialCount: 0,
    lastCandidateCount: 0,

    goals: [],
    observations: [],
    pending: [],
    history: [],
    lastSkip: null,
  }
}

function normalizeHistoryEntry(raw) {
  if (!isPlainObject(raw)) return null
  const at = Number(raw.at) || 0
  if (!at) return null
  return {
    at,
    outcome: String(raw.outcome ?? '').slice(0, 20),
    kind: String(raw.kind ?? '').slice(0, 20),
    need: PURPOSE_NEEDS.includes(raw.need) ? raw.need : '',
    action: String(raw.action ?? '').slice(0, 20),
    emotion: String(raw.emotion ?? '').slice(0, 20),
    purpose: clip(raw.purpose, 120),
    text: clip(raw.text, 200),
    planned: clip(raw.planned, 120),
    sourceId: clip(raw.sourceId, 80),
    goalId: String(raw.goalId ?? '').slice(0, 24),
    goalOwner: GOAL_OWNERS.includes(raw.goalOwner) ? raw.goalOwner : '',
    confidence: Number.isFinite(Number(raw.confidence)) ? clamp01(raw.confidence, 0) : null,
  }
}

function normalizePendingEntry(raw) {
  if (!isPlainObject(raw)) return null
  const text = clip(raw.text, 120)
  if (!text) return null
  return {
    id: String(raw.id ?? '').slice(0, 24) || `p-${hashId(text)}`,
    kind: String(raw.kind ?? 'share').slice(0, 20),
    need: PURPOSE_NEEDS.includes(raw.need) ? raw.need : '',
    action: String(raw.action ?? '').slice(0, 20),
    emotion: String(raw.emotion ?? '').slice(0, 20),
    text,
    source: String(raw.source ?? '').slice(0, 20),
    at: Number(raw.at) || 0,
    evidence: clip(raw.evidence, 120),
    createdAt: Number(raw.createdAt) || Date.now(),
    expiresAt: Number(raw.expiresAt) || 0,
    hits: clampInt(raw.hits, 0, 0, 99),
  }
}

export function normalizePurposeState(raw, now = Date.now()) {
  const base = createPurposeState(now)
  if (!isPlainObject(raw)) return base
  base.day = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.day ?? '')) ? String(raw.day) : localDateKey(now)
  base.countToday = clampInt(raw.countToday, 0, 0, 99)
  base.lastRunAt = Number(raw.lastRunAt) || 0
  base.lastAttemptAt = Number(raw.lastAttemptAt) || 0
  base.socialDay = ['open', 'rest'].includes(raw.socialDay) ? raw.socialDay : ''
  base.lastInboundAt = Number(raw.lastInboundAt) || 0
  base.lastSentAt = Number(raw.lastSentAt) || 0
  base.lastOutcome = String(raw.lastOutcome ?? '').slice(0, 24)
  base.lastPurpose = clip(raw.lastPurpose, 120)
  base.lastText = clip(raw.lastText, 200)
  base.nextFireAt = Number(raw.nextFireAt) || 0
  base.attempts = clampInt(raw.attempts, 0, 0, 20)
  base.drives = normalizeDrives(raw.drives)
  base.drivesAt = Number(raw.drivesAt) || 0
  base.replyHours = normalizeReplyHours(raw.replyHours)
  base.replyWeekday = normalizeCounts(raw.replyWeekday, 7)
  base.replyHoursSeen = (Array.isArray(raw.replyHoursSeen) ? raw.replyHoursSeen : [])
    .map(String)
    .slice(-200)
  base.needFeedback = normalizeNeedFeedback(raw.needFeedback)
  base.lastEmotion = String(raw.lastEmotion ?? '').slice(0, 20)
  base.lastEmotionText = clip(raw.lastEmotionText, 30)
  base.moods = normalizeMoods(raw.moods)
  base.moodsAt = Number(raw.moodsAt) || 0

  base.moodsMigratedAt = Number(raw.moodsMigratedAt) || 0
  base.lastGoalId = String(raw.lastGoalId ?? '').slice(0, 24)
  base.lastMaterialCount = clampInt(raw.lastMaterialCount, 0, 0, 999)
  base.lastCandidateCount = clampInt(raw.lastCandidateCount, 0, 0, 99)
  base.goals = normalizeGoals(raw.goals, now)
  base.observations = updateObservations(raw.observations, [], now)
  base.pending = (Array.isArray(raw.pending) ? raw.pending : [])
    .map(normalizePendingEntry)
    .filter(Boolean)
    .slice(-20)
  base.history = (Array.isArray(raw.history) ? raw.history : [])
    .map(normalizeHistoryEntry)
    .filter(Boolean)
    .slice(-200)
  base.lastSkip = isPlainObject(raw.lastSkip)
    ? { at: Number(raw.lastSkip.at) || 0, reason: String(raw.lastSkip.reason ?? '').slice(0, 80) }
    : null
  return base
}

export function ensurePurposeDay(state, now = Date.now()) {
  const day = localDateKey(now)
  if (state.day !== day) {
    state.day = day
    state.countToday = 0
    state.socialDay = ''
  }
  return state
}

function spreadContactTime(start, config, random) {
  const end = new Date(start)
  const { hh, mm } = parseClock(config.quietStart)
  end.setHours(hh, mm, 0, 0)
  if (end.getTime() <= start) end.setDate(end.getDate() + 1)
  const available =
    config.quietStart === config.quietEnd ? 180 : Math.floor((end.getTime() - start) / MINUTE) - 1
  const max = Math.max(0, Math.min(180, available))
  const min = Math.min(15, max)
  return start + (min + Math.floor(random() * (max - min + 1))) * MINUTE
}

function tomorrowContactTime(now, config, random) {
  const midnight = new Date(now)
  midnight.setHours(24, 0, 0, 0)
  const start = midnight.getTime()
  return spreadContactTime(
    inQuietHours(start, config) ? quietEndAfter(start, config) : start,
    config,
    random,
  )
}

export function ensurePurposeSchedule(
  state,
  {
    now = Date.now(),
    config = DEFAULT_PURPOSE_CONFIG,
    random = Math.random,
  }: EnsurePurposeScheduleOptions = {},
) {
  const skip = state.lastSkip
  if (
    skip &&
    ['quiet', 'daily-max'].includes(skip.reason) &&
    config.quietStart !== config.quietEnd &&
    state.nextFireAt === quietEndAfter(skip.at, config)
  ) {
    state.nextFireAt = spreadContactTime(state.nextFireAt, config, random)
  }
  if (!state.nextFireAt) {
    let at = now + Math.max(MINUTE, Math.min(config.initialDelayMinMs, config.gapMinMs))

    const shift = bestReplyHourShift(at, state.replyHours)
    if (shift > 0) at += shift
    if (inQuietHours(at, config)) at = spreadContactTime(quietEndAfter(at, config), config, random)
    state.nextFireAt = at
  }
  return state
}

function normalizeNeedFeedback(raw) {
  const out: Record<string, any> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const need of PURPOSE_NEEDS) {
    const s = raw[need]
    if (!s || typeof s !== 'object') continue
    const entry = {
      positive: clampInt(s.positive, 0, 0, 9999),
      negative: clampInt(s.negative, 0, 0, 9999),
      neutral: clampInt(s.neutral, 0, 0, 9999),
    }
    if (entry.positive || entry.negative || entry.neutral) out[need] = entry
  }
  return out
}

export function recordOwnerReplyHours(state, materials, now = Date.now()) {
  const hist = normalizeReplyHours(state.replyHours)
  const week = normalizeCounts(state.replyWeekday, 7)
  const seen = new Set(Array.isArray(state.replyHoursSeen) ? state.replyHoursSeen.map(String) : [])
  let changed = false
  for (const m of Array.isArray(materials) ? materials : []) {
    if (m?.kind !== 'owner') continue
    const at = Number(m.at) || 0
    if (!at || at > now) continue
    const id = String(m.id ?? '') || `t:${at}`
    if (seen.has(id)) continue
    seen.add(id)
    const d = new Date(at)
    hist[d.getHours()] += 1
    week[d.getDay()] += 1
    changed = true
  }
  if (changed) {
    state.replyHours = hist
    state.replyWeekday = week
    state.replyHoursSeen = [...seen].slice(-200)
  }
  return state
}

export function bestReplyWeekdayShift(
  at,
  replyWeekday = [],
  { minSamples = 7 }: BestReplyWeekdayShiftOptions = {},
) {
  const hist = normalizeCounts(replyWeekday, 7)
  const total = hist.reduce((s, v) => s + v, 0)
  if (total < minSamples) return 0
  const days = hist.filter((v) => v > 0).length
  if (days < 2) return 0
  const best = Math.max(...hist)
  if (best <= 0) return 0
  const cur = hist[new Date(at).getDay()]
  if (cur >= best * 0.5) return 0
  for (let add = 1; add <= 7; add += 1) {
    const t = new Date(at)
    t.setDate(t.getDate() + add)
    if (hist[t.getDay()] >= best * 0.8) return t.getTime() - at
  }
  return 0
}

export function planNextFire({
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
  lastRunAt = 0,
  countToday = 0,
  replyHours = [],
  replyWeekday = [],
  random = Math.random,
}: PlanNextFireOptions = {}) {
  const min = Math.max(5 * MINUTE, Number(config.gapMinMs) || DEFAULT_PURPOSE_CONFIG.gapMinMs)
  const max = Math.max(min, Number(config.gapMaxMs) || min)
  const gap = Math.round(min + random() * (max - min))
  let at
  if (config.dailyMax > 0 && countToday >= config.dailyMax) {
    at = tomorrowContactTime(now, config, random)
  } else if (lastRunAt > 0) {
    at = lastRunAt + gap

    if (at < now + 2 * MINUTE) at = now + 2 * MINUTE
  } else {
    at = now + Math.max(MINUTE, Math.min(config.initialDelayMinMs, min))
  }

  const shift = bestReplyHourShift(at, replyHours)
  if (shift > 0) at += shift

  const dayShift = bestReplyWeekdayShift(at, replyWeekday)
  if (dayShift > 0) at += dayShift
  if (inQuietHours(at, config)) at = spreadContactTime(quietEndAfter(at, config), config, random)
  return at
}

function waitUntil(at, reason) {
  return { action: 'wait', reason, nextFireAt: Math.max(0, Math.round(at)) }
}

export function evaluatePurposeTick({
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
  state,
  env = {},
  random = Math.random,
}: EvaluatePurposeTickOptions = {}) {
  ensurePurposeDay(state, now)
  if (!config.enabled || env.enabled === false) return waitUntil(0, 'disabled')
  if (env.modeOk === false) return waitUntil(now + 5 * MINUTE, 'mode')
  if (env.dshReady === false) return waitUntil(now + 5 * MINUTE, 'dsh')
  if (env.paused === true) return waitUntil(now + 10 * MINUTE, 'paused')
  if (env.ownerAllowed === false) return waitUntil(now + HOUR, 'owner-not-allowed')
  if (state.nextFireAt && now < state.nextFireAt) return waitUntil(state.nextFireAt, 'waiting')
  if (inQuietHours(now, config))
    return waitUntil(spreadContactTime(quietEndAfter(now, config), config, random), 'quiet')
  if (
    state.nextFireAt &&
    config.quietStart !== config.quietEnd &&
    inQuietHours(now - 15 * MINUTE, config)
  ) {
    const start = quietEndAfter(now - 15 * MINUTE, config)
    if (state.nextFireAt < start)
      return waitUntil(spreadContactTime(start, config, random), 'quiet')
  }
  if (config.dailyMax > 0 && state.countToday >= config.dailyMax)
    return waitUntil(tomorrowContactTime(now, config, random), 'daily-max')
  if (!state.socialDay) state.socialDay = (env.socialRandom ?? random)() < 0.25 ? 'rest' : 'open'
  if (env.busy === true) return waitUntil(now + 5 * MINUTE, 'busy')
  if (env.friendOk === false) return waitUntil(now + 6 * HOUR, 'not-friend')
  if (env.budgetBlocked === true) return waitUntil(now + 30 * MINUTE, 'budget')
  return { action: 'run', reason: 'due', nextFireAt: now }
}

export function markPurposeDelivered(
  state,
  { now = Date.now(), planned = null }: MarkPurposeDeliveredOptions = {},
) {
  ensurePurposeDay(state, now)
  state.countToday += 1
  state.lastAttemptAt = now
  state.attempts = (Number(state.attempts) || 0) + 1
  state.lastOutcome = 'pending'
  if (planned?.text) state.lastPurpose = clip(planned.text, 120)
  return state
}

export function markPurposeSkip(
  state,
  { now = Date.now(), reason = '', nextFireAt = 0 }: MarkPurposeSkipOptions = {},
) {
  state.lastSkip = { at: now, reason: String(reason ?? '').slice(0, 80) }
  if (nextFireAt > 0) state.nextFireAt = nextFireAt
  return state
}

export function applyPurposeOutcome(
  state,
  {
    now = Date.now(),
    config = DEFAULT_PURPOSE_CONFIG,
    outcome = 'sent',
    text = '',
    memo = null,
    planned = null,
    random = Math.random,
  }: ApplyPurposeOutcomeOptions = {},
) {
  ensurePurposeDay(state, now)
  state.lastRunAt = now
  state.lastOutcome = String(outcome ?? 'sent').slice(0, 24)
  state.lastPurpose = clip(memo?.purpose || planned?.text || state.lastPurpose || '', 120)
  state.lastText = clip(text || state.lastText || '', 200)
  const need = PURPOSE_NEEDS.includes(memo?.need)
    ? memo.need
    : PURPOSE_NEEDS.includes(planned?.need)
      ? planned.need
      : ''
  const action = memo?.action || planned?.action || ''
  const emotion = memo?.emotionText ? '' : planned?.emotion || ''
  state.lastEmotion = String(emotion || planned?.emotion || state.lastEmotion || '').slice(0, 24)
  state.lastEmotionText = clip(memo?.emotionText || state.lastEmotionText || '', 30)

  const goalId = String(planned?.goalId || '').slice(0, 24)
  const goal = goalId
    ? (Array.isArray(state.goals) ? state.goals : []).find((g) => g?.id === goalId)
    : null
  state.lastGoalId = goalId
  if (goal && (state.lastOutcome === 'sent' || state.lastOutcome === 'silent')) {
    goal.attempts = Math.min(20, (Number(goal.attempts) || 0) + 1)
    goal.lastActionAt = now
    if (state.lastOutcome === 'sent') {
      if (goal.status === 'hypothesis') goal.status = 'active'
      goal.confidence = Math.min(0.95, (Number(goal.confidence) || 0.3) + 0.03)
    } else {
      goal.confidence = Math.max(0.05, (Number(goal.confidence) || 0.3) - 0.03)
    }
  }

  state.drives = satisfyDrives(state.drives, { need, action, outcome: state.lastOutcome })
  state.drivesAt = now

  if (memo?.feelings?.drives) {
    state.drives = applyFeelingDeltas(state.drives, memo.feelings.drives)
    state.drivesAt = now
  }
  if (state.lastOutcome === 'sent') {
    state.lastSentAt = now
    state.attempts = 0

    if (memo?.status === '待续') {
      addPendingPurpose(state, {
        text: memo.followUp && memo.followUp !== '无' ? memo.followUp : memo.purpose || '',
        kind: memo.kind || 'curiosity',
        need: need || planned?.need || '',
        action: action || planned?.action || '',
        emotion: emotion || planned?.emotion || '',
        at: planned?.at,
        evidence: planned?.evidence,
        now,
        config,
      })
    } else if (memo?.status === '完成') {
      resolvePendingPurpose(state, memo.purpose || '')
    } else if (planned?.fromPending && planned?.text) {
      resolvePendingPurpose(state, planned.text)
    }
  } else if (state.lastOutcome === 'silent') {
    state.attempts = 0
    if (memo?.status === '待续') {
      addPendingPurpose(state, {
        text: memo.followUp && memo.followUp !== '无' ? memo.followUp : memo.purpose || '',
        kind: memo.kind || 'curiosity',
        need: need || planned?.need || '',
        action: action || planned?.action || '',
        emotion: emotion || planned?.emotion || '',
        at: planned?.at,
        evidence: planned?.evidence,
        now,
        config,
      })
    }
  }

  state.history.push({
    at: now,
    outcome: state.lastOutcome,
    kind: clip(memo?.kind || planned?.kind || '', 20),
    need,
    action,
    emotion: emotion || planned?.emotion || '',
    purpose: state.lastPurpose,
    text: state.lastText,
    planned: clip(planned?.text || '', 120),
    sourceId: clip(planned?.sourceId || '', 80),
    goalId,
    goalOwner: goal?.owner || planned?.goalOwner || '',
    confidence: goal?.confidence ?? planned?.confidence ?? null,
  })

  const retry =
    state.lastOutcome !== 'sent' &&
    state.lastOutcome !== 'silent' &&
    Number(state.attempts) < Number(config.maxAttempts)
  state.nextFireAt = retry
    ? now + Math.max(MINUTE, Number(config.retryMs) || DEFAULT_PURPOSE_CONFIG.retryMs)
    : planNextFire({
        now,
        config,
        lastRunAt: now,
        countToday: state.countToday,
        replyHours: state.replyHours,
        replyWeekday: state.replyWeekday,
        random,
      })
  prunePurposeState(state, { now, config })
  return state
}

export function prunePurposeState(
  state,
  { now = Date.now(), config = DEFAULT_PURPOSE_CONFIG }: PrunePurposeStateOptions = {},
) {
  const ttlMs =
    Math.max(1, Number(config.pendingTtlDays) || DEFAULT_PURPOSE_CONFIG.pendingTtlDays) * DAY
  state.pending = (Array.isArray(state.pending) ? state.pending : [])
    .filter((p) => p && p.text && (!p.expiresAt || Number(p.expiresAt) > now))
    .map((p) => ({ ...p, expiresAt: Number(p.expiresAt) || now + ttlMs }))
    .slice(-20)
  const limit = Math.max(10, Number(config.historyLimit) || DEFAULT_PURPOSE_CONFIG.historyLimit)
  state.history = (Array.isArray(state.history) ? state.history : []).slice(-limit)
  return state
}
