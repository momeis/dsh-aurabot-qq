import { inRange, type AdapterRange } from '../core/bot/adapter-range.ts'
import { boundPersona } from '../persona/bindings.ts'
import { roomOf, targetOfRoom } from '../core/bot/room.ts'
import { isOwnerRoom, type Owner } from '../core/config/owners.ts'
import { listMembership, type InboundAccess } from './inbound/filter/global-access.ts'
export type SharingPolicy = Parameters<typeof boundPersona>[0] & {
  adapterRanges?: Record<string, AdapterRange>
  owners?: Owner[]
  inboundAccess?: InboundAccess
  memory?: { enabled?: boolean; chatImpression?: boolean; sharing?: string; sharedGroups?: string[] }
  group?: { ownerBrief?: { enabled?: boolean; groups?: string[] } }
  debug?: boolean
}
export function authorizedGroup(
  cfg: SharingPolicy,
  platform: string,
  botId: string,
  channelId: string,
) {
  const selected = cfg.memory?.sharedGroups ?? cfg.group?.ownerBrief?.groups
  return (
    inRange(cfg.adapterRanges?.[botId], 'group', channelId) &&
    (!selected?.length || selected.includes(channelId)) &&
    listMembership(
      cfg.inboundAccess,
      { platform, id: botId },
      { type: 'group', channelId, userId: '' },
    ) === 'whitelisted'
  )
}

export function sharingMode(cfg: SharingPolicy) {
  return cfg.memory?.sharing ?? (cfg.group?.ownerBrief?.enabled === false ? 'off' : 'owner')
}

export function receivesGroupMemory(cfg: SharingPolicy, chatId: string) {
  const room = roomOf(chatId)
  const mode = sharingMode(cfg)
  if (!room || mode === 'off' || cfg.debug || cfg.memory?.enabled === false) return false
  return isOwnerRoom(cfg, chatId)
}

// Permission is attached to the actual login, not just the adapter instance.
export function sharedGroup(cfg: SharingPolicy, source: string, selfId: string, persona: string) {
  const target = targetOfRoom(source)
  return !!target && target.type !== 'private' && !!selfId && !!persona && !cfg.debug &&
    cfg.memory?.enabled !== false && sharingMode(cfg) !== 'off' &&
    authorizedGroup(cfg, target.platform, target.botId, target.id) &&
    (boundPersona(cfg, target) || persona) === persona
}

export function canReadGroup(cfg: SharingPolicy, destination: string, source: string,
  selfId: string, persona: string) {
  const to = targetOfRoom(destination)
  const from = targetOfRoom(source)
  return !!to && !!from && receivesGroupMemory(cfg, destination) &&
    to.platform === from.platform && to.botId === from.botId &&
    (boundPersona(cfg, to) || persona) === persona &&
    sharedGroup(cfg, source, selfId, persona)
}

export function privacyScope(cfg: SharingPolicy) {
  return JSON.stringify([cfg.owners, cfg.memory?.enabled, sharingMode(cfg), cfg.memory?.sharedGroups,
    cfg.memory?.chatImpression, cfg.adapterRanges, cfg.inboundAccess, cfg.persona?.current, cfg.persona?.bindings,
    (cfg.runtimeProfiles || []).filter(p => p.persona).map(p => [p.persona, p.bindings]), cfg.debug])
}
