import type { Element, Target } from './platform.js'
import type { Bot } from './bot.js'
import type { ChatModelChoice } from './services.js'
import type { ToolSpec } from './commands.js'

export interface ChatLine {
  role: 'user' | 'assistant'
  speaker: string
  text: string
  at?: number
}

export interface RoomTimeline {
  enabled(): boolean
  read(
    target: Target,
    selfId: string,
    persona: string,
  ): { room: string; busy: boolean; revision: number; arrival?: number; messages: ChatLine[] }
  record(target: Target, selfId: string, persona: string, line: ChatLine): Promise<boolean>
}

export interface MemoryWhere {
  room: string
  persona: string
  user: string
}

export interface RoomMemory {
  recall(
    where: MemoryWhere,
    query: string,
    limit: number,
  ): Promise<Array<{ id: string; text: string; changed: number }>>
  remember(where: MemoryWhere, text: string): Promise<{ ok: boolean; id: string }>
  tools(where: MemoryWhere): ToolSpec[]
}

export interface PersonaService {
  current(target?: Target): { id: string; name: string; body: string }
}

export interface FaceTable {
  idOf(name: string): string | number | undefined
  nameOf(id: string | number): string | undefined
}

export interface StickerSource {
  selfId: string
  active(): boolean
  read(element: Element, maxBytes: number): Promise<Buffer>
  add(path: string): Promise<string>
  rename(id: string, name: string): Promise<void>
  remove(id: string): Promise<void>
  list(limit: number): Promise<string[]>
}

export declare function faceService(platform: string, botId: string): string
export declare function stickerService(platform: string, botId: string): string
export declare function roomKey(target: Target): string

export interface ChatFacade {
  readonly available: boolean
  readonly lastOwnerChatAt: number
  readonly lastBotToOwner: { at: number; text: string }
  lastPrivateAt(userId: string): number
  memoryResetAt(userId: string, account?: { platform: string; botId: string }): number
  logChat(
    room: string,
    who: string,
    text: string,
    userId?: string,
    options?: { via?: string; at?: number },
  ): Promise<boolean>
  deleteChatLog(day: string, account?: { platform: string; botId: string; selfId?: string }): Promise<void>
  forgetChatLog(userId: string, query?: string, room?: string): Promise<number | undefined>
  chatLogRevision(): number
  chatLogDays(account?: { platform: string; botId: string; selfId?: string }): string[]
  chatLogOf(
    day: string,
    account?: { platform: string; botId: string; selfId?: string },
  ): Array<{
    t: number
    chatId: string
    who: string
    text: string
    uid?: string
    mid?: string
    selfId?: string
    personaId?: string
    personaName?: string
    forgottenAt?: number
  }>
  resetPersonChat(userId: string, account?: { platform: string; botId: string }): any
  resetChat(room: string): unknown
  joinTopic(room: string): void
  leaveTopic(room: string): void
  stats(): { received?: number; sent?: number; [key: string]: unknown }
  chatCooldown(room: string): { retryAt: number; message?: string } | null
  systemSessionCooldown(
    key: string,
    options?: Record<string, unknown>,
  ): { retryAt: number; message?: string } | null
  runTurnInChat(room: string, prompt: string, options?: Record<string, unknown>): Promise<any>
  noteSaid(room: string, text: string): void
  sessions(): Record<string, { sessionId?: string; [key: string]: unknown }>
  chatOfSession(sessionId: string): string
  turnSenders(sessionId: string): string[]
  turnDirectFromOwner(sessionId: string): boolean
  speakersOf(sessionId: string): string[]
  personaOf(sessionId: string): string
  lastTextOf(sessionId: string): string
  modelFor(chat: unknown): (ChatModelChoice & { reasoningEffort?: string }) | null | undefined
  markSlowNotice(sessionId: string): void
  recentFiles(room: string): Array<{ id?: string; name: string; [key: string]: unknown }>
  recentMedia(room: string): any
  recentImages(room: string): any
  referenceImage(chat: unknown, ref: string): Promise<Buffer | null>
  stickerElement(room: string, index: number): Element | null
  filterHistory(room: string, rows: any[]): any[]
  deliver(room: string, text: string, options?: Record<string, unknown>): Promise<any>
  sendText(room: string, text: string, ...rest: any[]): Promise<any>
  sendSegments(room: string, elements: Element[], ...rest: any[]): Promise<any>
  sendImage(room: string, file: string, ...rest: any[]): Promise<any>
  sendFile(room: string, file: string, name?: string): Promise<any>
  sendSticker(room: string, name: string): Promise<boolean>
  checkSendableFile(
    config: Record<string, any>,
    file: string,
  ): { src: string; external: boolean; size: number; maxBytes: number }
  runSystemTurn(
    key: string,
    title: string,
    prompt: string,
    options?: Record<string, unknown>,
  ): Promise<string>
  remountAll(): void
  transcribe(element: Element): Promise<string>
  owner(): string
  readonly modules: {
    dir(): string
    status(): Array<{ id: string; running?: boolean; [key: string]: unknown }>
  }
  connections(): Array<{ platform: string; [key: string]: unknown }>
  canReadMedia(bot: Bot, draft: unknown): boolean
  muted(room: string): boolean
  mutedUntil(room: string): number | undefined
  readonly persona: {
    current(): string
    look(sessionId?: string): { image: Buffer | null; references: unknown[]; appearance: string }
  }
}

export interface ProactiveFacade {
  readonly available: boolean
  submit(input: {
    text: string
    itemId?: string
    to?: string
    link?: string
    cause?: { kind: 'reply' | 'delegation' | 'background' }
  }): Promise<{ deliveryId: string | null; state: string }>
  statusOf(deliveryId: string): { state: string } | null
}
