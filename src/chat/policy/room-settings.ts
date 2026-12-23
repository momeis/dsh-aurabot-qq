import type { Target } from '../../types/core/target.ts'

type Settings = Record<string, any>
const sections = ['group', 'chat', 'files', 'media'] as const

export function chatSettingsKey(target: Pick<Target, 'platform' | 'type' | 'id'>) {
  return JSON.stringify([target.platform, target.type, target.id])
}

export function withRoomGroup<T extends Settings>(cfg: T, key: string, group: Settings): T {
  const rooms = { ...cfg.chatRooms }
  const settings = { ...rooms[key] }
  if (Object.keys(group).length) settings.group = group
  else delete settings.group
  if (Object.keys(settings).length) rooms[key] = settings
  else delete rooms[key]
  return { ...cfg, chatRooms: rooms }
}

function object(value: unknown): value is Settings {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export const defaultInputWait = {
  mode: 'adaptive' as 'fixed' | 'adaptive' | 'off',
  quietSec: 5,
  incompleteSec: 15,
  threshold: 0.8,
}

function waitPatch(raw: unknown) {
  const patch: Partial<typeof defaultInputWait> = {}
  if (!object(raw)) return patch
  if (['fixed', 'adaptive', 'off'].includes(raw.mode)) patch.mode = raw.mode
  for (const key of ['quietSec', 'incompleteSec', 'threshold'] as const) {
    const v = raw[key]
    const n = typeof v === 'string' && v.trim() ? Number(v) : v
    if (Number.isFinite(n))
      patch[key] = key === 'threshold'
        ? Math.max(0, Math.min(1, n))
        : Math.max(1, Math.min(key === 'quietSec' ? 15 : 30, n))
  }
  return patch
}

export function normalizeInputWait(raw: unknown) {
  const wait = { ...defaultInputWait, ...waitPatch(raw) }
  wait.incompleteSec = Math.max(wait.quietSec, wait.incompleteSec)
  return wait
}

export function inputWaitLimit(value: unknown, fallback: number): number {
  const seconds =
    typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN
  return Number.isFinite(seconds) ? Math.max(30, Math.min(90, Math.round(seconds))) : fallback
}

export function normalizeRoomSettings(value: unknown) {
  if (!object(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, patch]) => {
        if (!object(patch)) return false
        try {
          const scope = JSON.parse(key)
          return (
            Array.isArray(scope) &&
            scope.length === 3 &&
            ['group', 'private', 'channel'].includes(scope[1]) &&
            [scope[0], scope[2]].every((id) => typeof id === 'string' && id.trim()) &&
            JSON.stringify(scope) === key
          )
        } catch {
          return false
        }
      })
      .map(([key, patch]) => {
        const { merge: retired, ...settings } = patch
        if (object(settings.chat)) {
          const chat = { ...settings.chat }
          if (Object.hasOwn(chat, 'inputWait')) chat.inputWait = waitPatch(chat.inputWait)
          const limit = inputWaitLimit(chat.maxInputWaitSec, NaN)
          if (Number.isFinite(limit)) chat.maxInputWaitSec = limit
          else delete chat.maxInputWaitSec
          settings.chat = chat
        }
        if (object(settings.files)) {
          const { maxMB: retiredLimit, ...files } = settings.files
          settings.files = files
        }
        if (object(settings.media)) {
          const { receiveImages, maxImageMB, ...media } = settings.media
          settings.media = media
        }
        return [key, settings]
      }),
  )
}

function changes(base: Settings, next: Settings) {
  const patch: Settings = {}
  for (const key of Object.keys(base)) {
    if (
      [
        'overrides',
        'moduleOnlyGroups',
        'disabledGroups',
        '__proto__',
        'constructor',
        'prototype',
      ].includes(key) ||
      !Object.hasOwn(next, key)
    )
      continue
    const a = base[key],
      b = next[key]
    if (object(a) && object(b)) {
      const nested = changes(a, b)
      if (Object.keys(nested).length) patch[key] = nested
    } else if (JSON.stringify(a) !== JSON.stringify(b)) patch[key] = b
  }
  return patch
}

export function roomSettingsDiff(base: Settings, next: Settings) {
  const patch: Settings = {}
  for (const key of sections) {
    const values = changes(base[key] || {}, next[key] || {})
    if (Object.keys(values).length) patch[key] = values
  }
  return patch
}

function apply(base: Settings, patch: Settings) {
  const result = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (
      !Object.hasOwn(base, key) ||
      [
        'overrides',
        'moduleOnlyGroups',
        'disabledGroups',
        '__proto__',
        'constructor',
        'prototype',
      ].includes(key)
    )
      continue
    result[key] = object(base[key]) && object(value) ? apply(base[key], value) : value
  }
  return result
}

export function roomSettings<T extends Settings>(base: T, key?: string): T {
  const patch = key && base.chatRooms?.[key]
  if (!object(patch)) return base
  const result: Settings = { ...base }
  for (const key of sections)
    if (object(patch[key])) result[key] = apply(base[key] || {}, patch[key])
  if (patch.chat?.inputWait && result.chat)
    result.chat.inputWait = normalizeInputWait(result.chat.inputWait)
  if (object(result.files) && object(base.files))
    result.files = { ...result.files, maxMB: base.files.maxMB }
  if (object(patch.group) && key && object(base.group?.overrides)) {
    const [, , id] = JSON.parse(key)
    if (Object.hasOwn(base.group.overrides, id)) {
      const inherited = { ...base.group.overrides[id] }
      for (const field of Object.keys(patch.group)) delete inherited[field]
      result.group = { ...result.group, overrides: { ...base.group.overrides, [id]: inherited } }
    }
  }
  return result as T
}
