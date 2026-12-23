import { isFactTier, isPermanentTier } from './query/rules.ts'
import { isCurrent, retention, saidTime } from './query/query.ts'
import type { MemoryItem, MemoryState } from '../../../../src/types/memory.ts'

export type MemoryLayer = 'hot' | 'warm' | 'cold'

export function memoryLayerOf(
  it: MemoryItem,
  now = Date.now(),
  cfg: Record<string, any> = {},
): MemoryLayer {
  const current = isCurrent(it, now) && !it.supersededBy
  if (it.pin === true && current) return 'hot'
  if (it.archivedAt || !current) return 'cold'

  const coldRetention = Number(cfg.coldRetention ?? 0.15)
  const coldAfterDays = Number(cfg.coldAfterDays ?? 60)
  if (
    ['auto', 'event', 'diary'].includes(String(it.source || '')) &&
    !it.followUp &&
    !isFactTier(it.tier) &&
    !isPermanentTier(it.tier) &&
    retention(it, now, cfg.retentionBase) < coldRetention &&
    now - (saidTime(it) || 0) >= coldAfterDays * 86400_000
  )
    return 'cold'

  return 'warm'
}

export function sweepCold(
  state: MemoryState,
  now = Date.now(),
  cfg: Record<string, any> = {},
): { archived: number; skipped: number } {
  if (cfg.coldArchive !== true) return { archived: 0, skipped: 0 }

  let archived = 0
  let skipped = 0
  for (const item of state.items || []) {
    if (
      !item ||
      item.archivedAt ||
      !isCurrent(item, now) ||
      item.supersededBy ||
      item.pin === true ||
      item.followUp ||
      isPermanentTier(item.tier) ||
      item.tier === 0 ||
      item.source === 'abstract' ||
      ['hearsay', 'guess'].includes(String(item.status || '')) ||
      memoryLayerOf(item, now, cfg) !== 'cold'
    ) {
      skipped++
      continue
    }
    item.archivedAt = now
    archived++
  }

  return { archived, skipped }
}
