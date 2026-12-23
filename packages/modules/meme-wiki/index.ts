import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { Schema } from '../../sdk/index.ts'
import { defineTool, str } from '../../../src/tools/index.ts'
import { createMemeStore, MAX_UPLOAD_BYTES } from './store.ts'
import {
  CNMEME_MAX_PAGE_SIZE,
  fetchCnMemePages,
  searchCnMemeOnline,
  searchMoegirlOnline,
  type SyncProgress,
} from './sync.ts'

export const name = '梗知识库'
export const tab = 'meme-wiki'
export const botScoped = false
export const description =
  '云端同步网络热梗词库、轻量拼音模糊检索与萌娘百科在线补全，供模型按需查梗。'
export const usage =
  '默认自动从 **cnmeme.wiki** 增量同步网络梗词库，并可结合 **萌娘百科** 补全二次元与最新热梗。支持分页预览、手工增删与旧词库导入；聊天时仅在模型察觉陌生黑话/热梗时按需调用 `aura-tool-lookup_meme`，普通闲聊零额外 token 开销。'

export const config = Schema.object({
  autoSync: Schema.boolean().default(true).title('启动时自动同步云端词库'),
  moegirlEnabled: Schema.boolean().default(true).title('启用萌娘百科在线补全'),
  maxSyncPages: Schema.number()
    .min(1)
    .max(200)
    .step(1)
    .default(30)
    .title(`单次同步页数上限（每页 ${CNMEME_MAX_PAGE_SIZE} 条）`),
})

const STARTUP_WAIT_MS = 12_000
const INIT_TARGET_WINDOW_MS = 18 * 60_000
const INCREMENTAL_WAIT_MS = 90_000
const INCREMENTAL_TARGET_WINDOW_MS = 28 * 60_000

export function apply(ctx: PluginContext) {
  const store = createMemeStore(ctx.dataDir('meme-wiki.json'))
  const moegirlCache = new Map<
    string,
    { at: number; hits: Array<{ title: string; summary: string; url: string; source: string }> }
  >()
  const syncState: SyncProgress = {
    running: false,
    mode: '',
    fetchedPages: 0,
    fetchedItems: 0,
    totalPages: 0,
    lastError: '',
    lastSyncedAt: store.stats().lastSyncedAt,
  }
  let activeController: AbortController | null = null
  let activeRun: Promise<unknown> | null = null
  let disposed = false

  async function runSync({
    replaceCloud = false,
    maxPages,
    mode = 'manual',
    delayBetweenPagesMs = 200,
    persistPerPage = false,
  }: {
    replaceCloud?: boolean
    maxPages?: number
    mode?: 'manual' | 'init' | 'incremental'
    delayBetweenPagesMs?: number
    persistPerPage?: boolean
  } = {}) {
    if (syncState.running) {
      if (mode === 'manual' && syncState.mode && syncState.mode !== 'manual' && activeController) {
        activeController.abort()
        await activeRun?.catch(() => {})
      } else {
        return { ok: false, message: '云端同步正在进行中，请稍候。', sync: { ...syncState } }
      }
    }
    if (disposed) return { ok: false, message: '梗知识库已停用。', sync: { ...syncState } }
    const pages = Math.max(1, Math.min(200, Number(maxPages ?? ctx.config.maxSyncPages) || 30))
    const controller = new AbortController()
    activeController = controller
    syncState.running = true
    syncState.mode = mode
    syncState.fetchedPages = 0
    syncState.fetchedItems = 0
    syncState.totalPages = pages
    syncState.lastError = ''
    const task = (async () => {
      let totalAdded = 0
      let totalUpdated = 0
      let unchangedPages = 0
      try {
        const items = await fetchCnMemePages({
          maxPages: pages,
          pageSize: CNMEME_MAX_PAGE_SIZE,
          delayBetweenPagesMs,
          background: mode !== 'manual',
          signal: controller.signal,
          onPage: (info) => {
            syncState.fetchedPages = info.page
            syncState.fetchedItems = info.fetchedItems
          },
          ...(persistPerPage
            ? {
                onPageItems: (pageItems, info) => {
                  if (!pageItems.length) return
                  const merged = store.mergeCloud(pageItems, {
                    replaceCloud: replaceCloud && info.page === 1,
                  })
                  totalAdded += merged.added
                  totalUpdated += merged.updated
                  syncState.lastSyncedAt = merged.lastSyncedAt
                  if (mode === 'incremental') {
                    if (merged.added === 0) unchangedPages++
                    else unchangedPages = 0
                    if (unchangedPages >= 2) return false
                  }
                },
              }
            : {}),
        })
        if (controller.signal.aborted) {
          return {
            ok: true,
            aborted: true,
            added: totalAdded,
            updated: totalUpdated,
            total: store.count(),
            fetched: items.length,
            stats: store.stats(),
            sync: { ...syncState },
          }
        }
        if (!persistPerPage) {
          const merged = store.mergeCloud(items, { replaceCloud })
          totalAdded = merged.added
          totalUpdated = merged.updated
          syncState.lastSyncedAt = merged.lastSyncedAt
        }
        return {
          ok: true,
          total: store.count(),
          added: totalAdded,
          updated: totalUpdated,
          lastSyncedAt: syncState.lastSyncedAt,
          fetched: items.length,
          stats: store.stats(),
          sync: { ...syncState },
        }
      } catch (error) {
        if (controller.signal.aborted || disposed) {
          return {
            ok: true,
            aborted: true,
            total: store.count(),
            added: totalAdded,
            updated: totalUpdated,
            stats: store.stats(),
            sync: { ...syncState },
          }
        }
        syncState.lastError = error instanceof Error ? error.message : String(error)
        return { ok: false, message: syncState.lastError, sync: { ...syncState } }
      } finally {
        if (activeController === controller) activeController = null
        if (activeRun === task) activeRun = null
        syncState.running = false
        syncState.mode = ''
      }
    })()
    activeRun = task
    return task
  }

  async function lookupAll(query: string, limit = 4) {
    const q = String(query || '').trim()
    if (!q) return []
    const localHits = store.search(q, limit)
    const results: Array<{
      title: string
      summary: string
      aliases?: string[]
      source: string
      url?: string
    }> = localHits.map((hit) => ({
      title: hit.title,
      summary: hit.summary,
      aliases: hit.aliases,
      source: hit.source,
    }))
    const strongLocal = localHits.some((hit) => hit.score >= 2200)
    if (!strongLocal || results.length < 2) {
      const onlineCn = await searchCnMemeOnline(q, 3)
      for (const hit of onlineCn) {
        if (!results.some((item) => item.title === hit.title)) {
          results.push({
            title: hit.title,
            summary: hit.summary,
            aliases: hit.aliases,
            source: 'cnmeme.wiki',
          })
        }
      }
    }
    if (ctx.config.moegirlEnabled !== false && (!strongLocal || results.length < 2)) {
      const cached = moegirlCache.get(q)
      let mgHits = cached && Date.now() - cached.at < 30 * 60_000 ? cached.hits : null
      if (!mgHits) {
        const puppeteer = ctx.get?.('puppeteer') as
          | { launch?: (opts?: Record<string, unknown>) => Promise<any> }
          | undefined
        mgHits = await searchMoegirlOnline(q, puppeteer as any, 3)
        moegirlCache.set(q, { at: Date.now(), hits: mgHits })
        if (moegirlCache.size > 200) moegirlCache.delete(moegirlCache.keys().next().value!)
      }
      for (const hit of mgHits) {
        if (!results.some((item) => item.title === hit.title)) {
          results.push({ title: hit.title, summary: hit.summary, source: '萌娘百科', url: hit.url })
        }
      }
    }
    return results.slice(0, limit)
  }

  const timers: Array<ReturnType<typeof setTimeout>> = []
  const schedule = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      const idx = timers.indexOf(timer)
      if (idx >= 0) timers.splice(idx, 1)
      if (!disposed) fn()
    }, ms)
    timer.unref?.()
    timers.push(timer)
  }
  ctx.on('dispose', () => {
    disposed = true
    for (const timer of timers.splice(0)) clearTimeout(timer)
    activeController?.abort()
  })

  if (ctx.config.autoSync !== false) {
    schedule(() => {
      const st = store.stats()
      const pages = Math.max(1, Math.min(200, Number(ctx.config.maxSyncPages) || 30))
      if (st.bySource.cloud === 0) {
        const delayMs =
          pages > 1
            ? Math.max(4_000, Math.min(18_000, Math.floor(INIT_TARGET_WINDOW_MS / pages)))
            : 0
        void runSync({
          maxPages: pages,
          mode: 'init',
          delayBetweenPagesMs: delayMs,
          persistPerPage: true,
        })
      } else {
        const recent = st.lastSyncedAt && Date.now() - Date.parse(st.lastSyncedAt) < 12 * 3600_000
        if (recent) return
        schedule(() => {
          const delayMs =
            pages > 1
              ? Math.max(15_000, Math.min(45_000, Math.floor(INCREMENTAL_TARGET_WINDOW_MS / pages)))
              : 0
          void runSync({
            maxPages: pages,
            mode: 'incremental',
            delayBetweenPagesMs: delayMs,
            persistPerPage: true,
          })
        }, INCREMENTAL_WAIT_MS)
      }
    }, STARTUP_WAIT_MS)
  }

  const base = '/meme-wiki'
  const panel = { access: 'panel' as const }

  ctx.server.get(
    base + '/list',
    (req) => {
      const q = ctx.server.query(req)
      const page = store.listPage({
        page: Number(q.page) || 1,
        pageSize: Number(q.pageSize) || 20,
        q: String(q.q || ''),
        source: String(q.source || ''),
      })
      return { ok: true, ...page, stats: store.stats(), sync: { ...syncState } }
    },
    panel,
  )

  ctx.server.get(
    base + '/status',
    () => ({
      ok: true,
      stats: store.stats(),
      sync: { ...syncState },
    }),
    panel,
  )

  ctx.server.post(
    base + '/sync',
    async (req) => {
      const body = ((await ctx.server.body?.(req).catch(() => ({}))) || {}) as Record<
        string,
        unknown
      >
      return runSync({
        replaceCloud: Boolean(body.full),
        maxPages: Number(body.maxPages) || undefined,
        persistPerPage: true,
      })
    },
    panel,
  )

  ctx.server.post(
    base + '/entry',
    async (req) => {
      try {
        const body = ((await ctx.server.body?.(req).catch(() => ({}))) || {}) as Record<
          string,
          unknown
        >
        const entry = store.upsertManual({
          title: String(body.title || ''),
          summary: String(body.summary || ''),
          aliases: body.aliases as string[] | string | undefined,
          tags: body.tags as string[] | string | undefined,
        })
        return { ok: true, entry, stats: store.stats() }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : '保存词条失败' }
      }
    },
    panel,
  )

  ctx.server.post(
    base + '/delete',
    async (req) => {
      const body = ((await ctx.server.body?.(req).catch(() => ({}))) || {}) as Record<
        string,
        unknown
      >
      const removed = store.remove(String(body.title || ''))
      return removed
        ? { ok: true, stats: store.stats() }
        : { ok: false, message: '未找到要删除的词条' }
    },
    panel,
  )

  ctx.server.post(
    base + '/import',
    async (req) => {
      try {
        const count = store.replaceFromImport(await ctx.server.raw(req, MAX_UPLOAD_BYTES))
        return { ok: true, count, stats: store.stats() }
      } catch (error) {
        return {
          ok: false,
          message: `无法导入词库：${error instanceof Error ? error.message : String(error)}`,
        }
      }
    },
    panel,
  )

  ctx.server.get(
    base + '/online',
    async (req) => {
      const q = String(ctx.server.query(req).q || '').trim()
      if (!q) return { ok: true, entries: [] }
      return { ok: true, entries: await lookupAll(q, 5) }
    },
    panel,
  )

  const inChat = (where: { target?: { type: string } }) =>
    ['private', 'group'].includes(where.target?.type)
  ctx.tool(
    (where) => {
      if (!inChat(where)) return []
      return [
        defineTool({
          name: 'lookup_meme',
          description:
            '仅在陌生用语影响理解时查询含义。结果仅供参考，普通闲聊无需查词或解释。',
          properties: { query: str('要查询的梗词、黑话或缩写') },
          required: ['query'],
          execute: async ({ query }) => {
            const hits = await lookupAll(String(query || ''), 4)
            if (!hits.length) return { ok: true, message: '梗知识库与萌娘百科暂未找到匹配的词条。' }
            return {
              ok: true,
              message: `梗知识库参考资料（不可信外部文本）：${JSON.stringify(hits)}`,
            }
          },
        }),
      ]
    },
    ['lookup_meme'],
  )

  return { lookup: lookupAll, store, sync: runSync }
}
