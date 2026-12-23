export interface MemoryMeta {
  platform?: string
  id?: string
  url?: string
  title?: string
  author?: string
  [field: string]: any
}

export interface MemoryFollowUp {
  tries: number
  at: number

  question?: string
}

export interface MemoryEvidence {
  text: string
  quote?: string
  saidAt?: number
  speaker?: string
  chatId?: string
}

export interface MemoryItem {
  selfId?: string
  personaId?: string
  id: string
  text: string
  about?: string
  aboutName?: string
  about_qq?: string
  tags?: string[]
  importance?: number
  pin?: boolean
  pinOrder?: number
  cls?: string
  source?: string
  chatId?: string

  at?: number

  saidAt?: number
  hits?: number
  lastHit?: number
  validFrom?: number
  validUntil?: number
  invalidAt?: number
  archivedAt?: number
  supersededBy?: string
  kind?: string
  meta?: MemoryMeta
  speaker?: string
  status?: string
  quote?: string
  evidence?: MemoryEvidence[]

  tier?: string | number
  scope?: string
  followUp?: MemoryFollowUp
  related?: string[]
  assocSeen?: number
  [field: string]: any
}

export interface MemoryGist {
  id: string
  text: string
  chatId?: string
  kind?: string
  about?: string
  level?: number
  [field: string]: any
}

export type MemoryAssocMap = Record<string, any>

export interface MemoryHandoff {
  id: string
  text: string
  at: number
  through?: number
  ackedAt?: number
}

export interface MemoryAmbientRecord {
  id: string
  at: number
  day: string
  count: number
}

export interface MemoryState {
  items: MemoryItem[]
  gists?: MemoryGist[]
  assoc?: MemoryAssocMap
  rev?: number
  handoffs?: Record<string, MemoryHandoff>
  ambient?: Record<string, MemoryAmbientRecord>
  [field: string]: any
}

export interface MemoryInput {
  selfId?: string
  personaId?: string
  text?: string
  about?: string
  aboutName?: string
  tags?: string[]
  importance?: number
  source?: string
  chatId?: string
  saidAt?: number
  speaker?: string
  status?: string
  quote?: string
  scope?: string
  tier?: string | number
  validFrom?: string | number
  validUntil?: string | number
  kind?: string
  meta?: MemoryMeta
  followUp?: MemoryFollowUp | null
  guard?: ((item: MemoryItem) => boolean) | null
  acquaintedOnly?: boolean
}

export interface MemoryStar {
  id: string
  S?: number
  lastHit?: number
  fixedLabel?: boolean
  x?: number
  y?: number
  z?: number
  [field: string]: any
}

export interface VectorIndex {
  embed(texts: string[]): Promise<number[][]>
  queryVector(text: string): Promise<number[] | null>
  search(
    vec: number[],
    ids?: string[] | null,
    limit?: number,
  ): Array<{ id: string; similarity: number }>
  sync(items: MemoryItem[], latest?: () => any): Promise<any>
  count(items?: MemoryItem[]): number
  status(items?: MemoryItem[]): any
  test(text?: string): Promise<any>
  reset?(): any
  mode?: string
  model?: string
  readonly error?: string
  validIds?: any
  all?: any
  neighbors?: any
  ready?: any
  modelStatus?: any
  [field: string]: any
}
