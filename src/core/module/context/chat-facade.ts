import type { BotLike } from '../../../types/adapter/bot.ts'
import type { ChatFacade } from '../../../types/plugin/ctx.ts'

const HUB_METHODS = [
  'sessions',
  'chatOfSession',
  'turnDirectFromOwner',
  'personaOf',
  'lastTextOf',
  'modelFor',
  'markSlowNotice',
  'recentFiles',
  'inspectRecentImage',
  'recentMedia',
  'recentImages',
  'referenceImage',
  'stickerElement',
  'filterHistory',
  'deliver',
  'sendText',
  'sendSegments',
  'sendImage',
  'sendFile',
  'sendSticker',
  'checkSendableFile',
  'runSystemTurn',
  'remountAll',
  'runTurnInChat',
  'receiveOwnerMessage',
  'turnSendersAllOwner',
  'noteSaid',
  'logChat',
  'forgetChatLog',
  'deleteChatLog',
  'resetPersonChat',
  'chatLogDays',
  'chatLogOf',
  'resetChat',
  'joinTopic',
  'leaveTopic',
] as const

export function createChatFacade(core: Record<string, any>): ChatFacade {
  const hub = () => core.hub ?? {}
  const mutes = () => core.mutes?.()
  const call =
    (name: string) =>
    (...args: unknown[]) => {
      const fn = hub()[name]
      return typeof fn === 'function' ? fn(...args) : undefined
    }
  const facade = {
    ...Object.fromEntries(HUB_METHODS.map((name) => [name, call(name)])),
    speakersOf: (sessionId: string) => hub().speakersOf?.(sessionId) ?? [],
    turnSenders: (sessionId: string) => hub().turnSenders?.(sessionId) ?? [],
    get available() {
      return Boolean(core.hub)
    },
    get lastOwnerChatAt() {
      return Number(hub().lastOwnerChatAt) || 0
    },
    get lastBotToOwner() {
      return hub().lastBotToOwner ?? { at: 0, text: '' }
    },
    stats: () => hub().stats?.() ?? {},
    chatLogRevision: () => hub().chatLogRevision?.() ?? 0,
    lastPrivateAt: (userId: string) => Number(hub().lastPrivateAt?.(userId)) || 0,
    memoryResetAt: (userId: string, account?: { platform: string; botId: string }) =>
      Number(hub().memoryResetAt?.(userId, account)) || 0,
    chatCooldown: (room: string) => hub().chatCooldown?.(room) ?? null,
    systemSessionCooldown: (key: string, options?: Record<string, unknown>) =>
      hub().systemSessionCooldown?.(key, options) ?? null,
    transcribe: (element: unknown) => call('localTranscribe')(element),
    owner: () => String(core.identity?.owner?.() || ''),
    modules: {
      dir: () => {
        try {
          return String(core.modules?.dir?.() ?? core.modules?.dir ?? '')
        } catch {
          return ''
        }
      },
      status: () => {
        try {
          return core.modules?.status?.() ?? []
        } catch {
          return []
        }
      },
    },
    connections: () => core.adapters?.connections?.() ?? [],
    canReadMedia: (bot: BotLike, draft: unknown) =>
      core.canReadMedia ? core.canReadMedia(bot, draft) !== false : true,
    muted: (room: string) => {
      try {
        return Boolean(mutes()?.muted(room))
      } catch {
        return false
      }
    },
    mutedUntil: (room: string) => mutes()?.until?.(room),
    persona: {
      current: () => {
        try {
          return String(core.personas?.current?.() || '')
        } catch {
          return ''
        }
      },
      look: (sessionId?: string) =>
        core.personas?.look?.(sessionId) ?? { image: null, references: [], appearance: '' },
    },
  }
  return facade as unknown as ChatFacade
}
