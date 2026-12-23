import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createVecStore } from './vector-store.ts'
import { createEmbedder } from './embed.ts'

export const LOCAL_MODEL = 'bge-small-zh-v1.5-int8'

const SYNC_MAX_PER_RUN = 300
const BATCH = 10

export function resolveAssets(dataDir) {
  const assets = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
  const buildRoot = assets('../../../../..')
  const packageRoot = basename(buildRoot) === 'lib' ? dirname(buildRoot) : buildRoot
  const cands = [
    join(dataDir, 'models'),
    join(dataDir, 'memory-assets'),
    assets('../../models'),
    join(packageRoot, 'data', 'models'),
  ]
  for (const dir of cands) {
    if (existsSync(join(dir, 'model_int8.onnx')) && existsSync(join(dir, 'vocab.txt'))) return dir
  }
  return null
}

export function createLocalVectorIndex({ dataDir, indexDir = dataDir, log }) {
  const file = join(indexDir, 'local-vectors.json')
  const store = createVecStore(file, { model: LOCAL_MODEL })
  let assets = resolveAssets(dataDir)
  let embedder = assets ? createEmbedder(assets) : null

  let lastError = assets
    ? ''
    : '本地向量模型缺失：models/ 目录里应该有 model_int8.onnx 和 vocab.txt（插件包自带；手动安装时把它们放进数据目录的 models/ 也可以）'

  let lastErrorAt = null
  function inferenceFailed(error) {
    lastError = String(error?.message || error || '本地向量计算失败')
    lastErrorAt = Date.now()
    log?.warn?.(`本地向量计算失败：${lastError}`)
  }
  function inferenceSucceeded() {
    lastError = ''
    lastErrorAt = null
  }

  const sigOfItem = (m) => {
    const text = String(m.text || '')
    let h = 2166136261
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return `${m.at || 0}|${text.length}|${(h >>> 0).toString(36)}`
  }

  function ready() {
    if (!embedder) return false

    if (typeof embedder.probe === 'function') {
      const why = embedder.probe()
      if (why) {
        lastError = why
        return false
      }
    } else if (embedder.error) return false
    return true
  }

  async function ensureModel() {
    if (ready()) return true
    const dir = resolveAssets(dataDir)
    if (!dir) return false
    assets = dir
    embedder = createEmbedder(assets)
    lastError = embedder.error || ''
    return ready()
  }

  async function embed(texts) {
    if (!ready() && !(await ensureModel())) throw new Error(lastError || '本地向量不可用')
    const list = Array.isArray(texts) ? texts : [texts]
    const out = []
    for (const t of list) {
      try {
        out.push(await embedder.embed(t))
      } catch (error) {
        inferenceFailed(error)
        throw error
      }
    }
    if (out.length) inferenceSucceeded()
    return out
  }

  async function queryVector(text) {
    const [vec] = await embed([text])
    return vec
  }

  function search(vec, ids, limit = 6) {
    if (!vec) return []
    const allow = ids ? new Set(ids) : null

    const want = Number(limit)
    const cap = Number.isFinite(want) && want > 0 ? want : allow ? allow.size : 200

    return store
      .topK(vec, cap, allow ? (id) => allow.has(id) : undefined)
      .map((h) => ({ id: h.id, similarity: h.sim }))
  }

  async function sync(items, latest = () => items) {
    if (!ready() && !(await ensureModel())) return 0

    const live = (Array.isArray(items) ? items : []).filter(
      (m) => m && m.id && String(m.text || '').trim(),
    )

    const pruned = store.keep(live.map((m) => String(m.id)))
    let computed = 0
    let dirty = pruned
    for (const m of live) {
      if (computed >= SYNC_MAX_PER_RUN) break
      const id = String(m.id)
      const sig = sigOfItem(m)
      if (store.has(id) && store.sigOf(id) === sig) continue
      try {
        const vec = await embedder.embed(String(m.text || ''))
        store.put(id, vec, sig)
        inferenceSucceeded()
        computed++
        dirty = true
      } catch (error) {
        inferenceFailed(error)
        break
      }

      if (computed % BATCH === 0) {
        if (dirty) {
          store.flush()
          dirty = false
        }
        await new Promise((r) => setImmediate(r))
      }
    }

    if (dirty) store.flush()
    return computed
  }

  function validIds(items) {
    const list = Array.isArray(items) ? items : []
    return list.filter((m) => m && m.id && store.has(String(m.id))).map((m) => String(m.id))
  }

  function count(items) {
    if (!Array.isArray(items)) return store.size
    return items.filter((m) => m && m.id && store.has(String(m.id))).length
  }

  function all() {
    const out = new Map()
    for (const id of store.ids()) {
      const v = store.get(id)
      if (v) out.set(id, v)
    }
    return out
  }

  function neighbors(id, k = 4) {
    const v = store.get(String(id))
    if (!v) return []
    return store
      .topK(v, k + 1)
      .filter((h) => h.id !== String(id) && h.sim > 0.45)
      .slice(0, k)
      .map((h) => ({ id: h.id, sim: h.sim }))
  }

  return {
    mode: 'local',
    embed,
    queryVector,
    search,
    sync,
    validIds,
    count,
    all,
    neighbors,
    ready,
    model: LOCAL_MODEL,

    modelStatus: () => ({
      present: Boolean(resolveAssets(dataDir)),
      running: false,
      error: lastError || '',
    }),

    status: (items?) => ({
      ok: true,
      enabled: true,
      configured: Boolean(resolveAssets(dataDir)),
      mode: 'local',
      provider: 'local',
      model: LOCAL_MODEL,
      dims: 0,
      indexed: count(items),
      total: Array.isArray(items) ? items.length : store.size,
      ready: ready(),
      lastError: lastError || '',
      lastErrorAt,
    }),

    test: async (text) => {
      if (!ready()) return { ok: false, message: lastError || '本地向量不可用' }
      const t0 = Date.now()
      const vec = await queryVector(String(text || '今天想吃白米饭'))
      return { ok: true, mode: 'local', model: LOCAL_MODEL, dims: vec.length, ms: Date.now() - t0 }
    },
    get error() {
      return lastError
    },
  }
}
