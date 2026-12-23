import { tempV2Dir } from '../helpers/v2-data.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  unlinkSync,
  renameSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cleanupDir } from '../helpers/cleanup.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { readSettings, writeSettings } from '../../src/core/config/state/files.ts'
import { commitConfig, configRevision, loadConfig } from '../../src/core/config/state/persist.ts'
import {
  createBackup,
  stageRestore,
  applyPendingRestore,
} from '../../packages/app/backup/backup.ts'
import { historyBeforeTurn } from '../../packages/modules/chat/history.ts'

test('七条连发只进入当前轮；此前同文的独立消息仍可补看', () => {
  const texts = ['我发现', '了', '一个事情', 'iwara', '好像', '是', '一个网站啊']
  const current = texts.map((content, i) => ({ id: String(i), createdAt: i + 1, content }))
  const old = { id: 'older', createdAt: 0, content: texts[0] }
  const ids = new Set(current.map((m) => m.id))
  assert.deepEqual(historyBeforeTurn(current, ids), [])
  assert.deepEqual(historyBeforeTurn([...current].reverse().concat(old), ids), [old])
})

test('首次保存默认配置保留对象和版本，后续修改只拒绝真实的同字段冲突', (t) => {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'aurabot-first-save-'))
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  prepareStorage()
  const initial = loadConfig()
  const revision = configRevision()
  const saved = commitConfig({ ...initial }, initial)
  assert.equal(saved, initial)
  assert.equal(configRevision(), revision)
  assert.equal(readSettings().ownerName, initial.ownerName)

  const other = loadConfig()
  const updated = commitConfig({ ...saved, ownerName: '脚本' }, saved)
  assert.equal(configRevision(), revision + 1)
  assert.equal(readSettings().ownerName, '脚本')
  assert.throws(() => commitConfig({ ...other, ownerName: '另一位' }, other), /刷新/)
  const merged = commitConfig({ ...other, bridge: { ...other.bridge, http: true } }, other)
  assert.equal(merged.ownerName, updated.ownerName)
  assert.equal(readSettings().bridge.http, true)
})

test('旧目录迁移、独立插件写入、并发编辑和备份恢复', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-layout-'))
  const previousDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previousDir) process.env.AURABOT_DATA_DIR = previousDir
    else delete process.env.AURABOT_DATA_DIR
    cleanupDir(root)
  })
  mkdirSync(join(root, 'persona-data', 'alice'), { recursive: true })
  writeFileSync(join(root, 'persona-data/alice/sessions.json'), '{"old":"session"}')
  mkdirSync(join(root, 'chatlog'))
  writeFileSync(join(root, 'chatlog/sample.jsonl'), 'line')
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({ enabled: true, ext: { foo: { a: 1 }, bar: { b: 2 } }, modules: {} }),
  )
  prepareStorage()
  prepareStorage()
  assert.deepEqual(readdirSync(root).sort(), ['config', 'data', 'logs', 'mappings'])
  assert.equal(readFileSync(join(root, 'logs/chat/sample.jsonl'), 'utf8'), 'line')
  const initial = readSettings()
  const entries = JSON.parse(readFileSync(join(root, 'mappings/plugin-instances.json'), 'utf8'))
  const barFile = join(
    root,
    'config/@local/bar',
    entries.find((e) => e.id === 'bar').uuid, 'config.json',
  )
  const barTime = statSync(barFile, { bigint: true }).mtimeNs
  const foo = structuredClone(initial)
  foo.ext.foo.a = 3
  writeSettings(foo, initial)
  assert.equal(statSync(barFile, { bigint: true }).mtimeNs, barTime)
  const bar = structuredClone(initial)
  bar.ext.bar.b = 4
  writeSettings(bar, initial)
  assert.equal(readSettings().ext.foo.a, 3)
  const conflict = structuredClone(initial)
  conflict.ext.foo.a = 5
  assert.throws(() => writeSettings(conflict, initial), /刷新/)
  const removed = structuredClone(readSettings())
  delete removed.ext.foo
  writeSettings(removed, readSettings())
  assert.throws(() => writeSettings(conflict, initial), /刷新/)
  const b = await createBackup({ version: '2.0' })
  assert.deepEqual(b.skipped, [])
  assert.equal((await stageRestore(b.file)).ok, true)
  assert.ok(applyPendingRestore(42) > 0)
  assert.equal(readSettings().ext.bar.b, 4)
  assert.ok(existsSync(join(root, 'mappings/personas/alice/sessions.json')))
})

test('迁移编码文件名，同名插件和同插件的两个实例独立落盘', (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-scope-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (prev) process.env.AURABOT_DATA_DIR = prev
    else delete process.env.AURABOT_DATA_DIR
    cleanupDir(root)
  })
  prepareStorage()
  for (const id of ['first/voice', 'second/voice', 'shangxueink/commands']) {
    const settings = {
      instances: [
        { id: 'first', config: { n: 1 } },
        { id: 'second', config: { n: 2 } },
      ],
    }
    writeFileSync(
      join(root, 'config/plugin-' + encodeURIComponent(id) + '.json'),
      JSON.stringify({ id, settings, sections: {} }),
    )
  }
  const legacyData = join(root, 'data/plugins/@shangxueink/commands')
  mkdirSync(legacyData, { recursive: true })
  writeFileSync(join(legacyData, 'state.json'), '{}')
  prepareStorage()
  assert.equal(
    readFileSync(join(root, 'data/plugins/@aurabot-plugin/commands/state.json'), 'utf8'),
    '{}',
  )
  const cfg = readSettings()
  const index = join(root, 'mappings/plugin-instances.json')
  const entries = JSON.parse(readFileSync(index))
  assert.equal(new Set(entries.map((e) => e.uuid)).size, 9)
  for (const entry of entries) {
    const pkg = entry.id === 'shangxueink/commands' ? '@aurabot-plugin/commands' : '@' + entry.id
    const parent = join(root, 'config', pkg)
    const path = join(parent, entry.uuid, 'config.json')
    assert.ok(existsSync(path))
    // 模拟从旧目录升级到一半时丢失索引。
    if (entry.instance) renameSync(path, join(parent, entry.uuid + '.json'))
  }
  assert.ok(!readdirSync(join(root, 'config')).some((n) => n.includes('%2F')))
  unlinkSync(index)
  assert.deepEqual(readSettings(), cfg)
  assert.deepEqual(
    JSON.parse(readFileSync(index))
      .map((e) => e.uuid)
      .sort(),
    entries.map((e) => e.uuid).sort(),
  )
})

test('沙盒更名保留配置 UUID，只清理旧的默认账号放行规则', (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-sandbox-mapping-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  prepareStorage()
  const id = 'adapter-sandbox'
  const legacy = { platform: 'sandbox', botId: 'sandbox-bot' }
  const custom = { platform: 'sandbox', botId: 'external' }
  writeSettings(
    {
      modules: { sandbox: { removed: true } },
      ext: { sandbox: { selfId: 'local' } },
      inboundAccess: { allBots: [legacy, custom] },
    },
    {},
  )
  const mapping = () =>
    JSON.parse(readFileSync(join(root, 'mappings/plugin-instances.json'), 'utf8'))
  const uuid = mapping().find((row) => row.id === 'sandbox').uuid
  const cfg = readSettings()
  assert.deepEqual(cfg.modules[id], { enabled: false })
  assert.deepEqual(cfg.ext[id], { selfId: 'local' })
  assert.deepEqual(cfg.inboundAccess.allBots, [custom])
  assert.equal(mapping().find((row) => row.id === id).uuid, uuid)
  assert.equal(
    mapping().some((row) => row.id === 'sandbox'),
    false,
  )
  assert.equal(existsSync(join(root, 'config/@aurabot-plugin/sandbox', uuid, 'config.json')), false)
  assert.deepEqual(readSettings(), cfg)
  const edited = structuredClone(cfg)
  edited.inboundAccess.allBots.push(legacy)
  writeSettings(edited, cfg)
  assert.deepEqual(readSettings().inboundAccess.allBots, [custom, legacy])
})

for (const shell of [false, true]) {
  test(`OneBot 更名保留主账号和额外实例的配置 UUID 与账号数据引用（${shell ? '含新版空配置' : '仅旧版'}）`, (t) => {
    const root = tempV2Dir(join(tmpdir(), 'aurabot-onebot-upgrade-'))
    const previous = process.env.AURABOT_DATA_DIR
    process.env.AURABOT_DATA_DIR = root
    t.after(() => {
      if (previous) process.env.AURABOT_DATA_DIR = previous
      else delete process.env.AURABOT_DATA_DIR
      cleanupDir(root)
    })
    prepareStorage()
    const old = 'adapter-qq-onebot-v11'
    const id = 'adapter-onebot'
    const owners = [{ platform: 'qq', botId: old, userId: '1001' }]
    const settings = { selfId: '42', instances: [{ id: 'second', config: { selfId: '43' } }] }
    const model = { provider: 'test', model: 'test' }
    writeSettings(
      {
        modules: { [old]: { enabled: false, instanceBotIds: [old + '@second'] } },
        ext: { [old]: settings, ...(shell && { [id]: {} }) },
        adapterRanges: { [old + '@second']: { private: false } },
        owners,
        chatModels: { pendingBots: { [old]: model } },
      },
      {},
    )
    const mapping = () =>
      JSON.parse(readFileSync(join(root, 'mappings/plugin-instances.json'), 'utf8'))
    const original = mapping().filter((row) => row.id === old)
    assert.equal(original.length, 2)
    const cfg = readSettings()
    assert.deepEqual(cfg.ext[id], settings)
    assert.deepEqual(cfg.adapterRanges, { [id + '@second']: { private: false } })
    assert.ok(!Object.hasOwn(cfg.ext, old))
    assert.deepEqual(cfg.owners, owners)
    assert.equal(cfg.modules[id].enabled, false)
    assert.deepEqual(cfg.modules[id].instanceBotIds, [id + '@second'])
    assert.deepEqual(cfg.modules[id].legacyOneBotInstances, [id, id + '@second'])
    assert.deepEqual(cfg.chatModels.pendingBots, { [id]: model })
    for (const row of original) {
      assert.equal(mapping().find((r) => r.id === id && r.instance === row.instance)?.uuid, row.uuid)
      assert.ok(existsSync(join(root, 'config/@aurabot-plugin', id, row.uuid, 'config.json')))
    }
    assert.deepEqual(readSettings(), cfg)
  })
}
