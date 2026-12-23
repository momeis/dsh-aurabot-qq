import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { testDatabase } from '../helpers/database.js'
import { hostCtx } from '../helpers/chat-facade.js'
import {
  botOverrideKey,
  configForBot,
  mergeFromPanel,
  normalize,
  pruneBotOverridesForAdapter,
  publicConfig,
} from '../../src/core/config/index.ts'
import { readSettings, writeSettings } from '../../src/core/config/state/files.ts'
import { Schema } from '../../src/core/config/shape/schema.ts'
import { createModules } from '../../src/core/module/index.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import { registerConfigRoutes } from '../../packages/app/panel/system/config.ts'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import * as voiceMod from '../../packages/modules/voice/index.ts'
import * as moodMod from '../../packages/modules/mood/index.ts'
import { apply as applyMemory } from '../../packages/modules/memory/index.ts'
import {
  applyScopedDraftUpdate,
  buildScopedDraft,
  buildScopedFieldDefaults,
  collectBotScopeOptions,
  supportsAdapterScope,
} from '../../client/tabs/system/bot-scope-state.ts'

const silent = { info() {}, debug() {}, warn() {}, error() {} }

function makeHttpMock() {
  const routes = new Map()
  return {
    routes,
    route(path, fn) {
      routes.set(path, fn)
    },
    get(path, fn) {
      routes.set(`GET ${path}`, fn)
      routes.set(path, fn)
    },
    post(path, fn) {
      routes.set(`POST ${path}`, fn)
      routes.set(path, fn)
    },
    readBody: async (req) => req?.body ?? {},
    body: async (req) => req?.body ?? {},
    query: (req) => req?.query ?? {},
    async call(path, { method = 'POST', body = {}, query = {} } = {}) {
      const fn = routes.get(`${method} ${path}`) || routes.get(path)
      assert.ok(fn, `route not registered: ${method} ${path}`)
      return fn({ method, body, query }, { once() {} })
    },
  }
}

function makeKernelFixture(t, { builtins = [], initialConfig = {}, core = {} } = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-bot-scope-'))
  const previousDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  let cfg = normalize({
    enabled: true,
    ...initialConfig,
    modules: {
      ...Object.fromEntries(builtins.map((def) => [def.id, { enabled: true }])),
      ...(initialConfig.modules || {}),
    },
  })
  const modules = createModules({
    ctx: {},
    core,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = normalize(next)
    },
    logger: { child: () => silent },
    version: 'test',
    builtins,
  })
  t.after(() => {
    modules.dispose()
    if (previousDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previousDir
    cleanupDir(dir)
  })
  return {
    dir,
    modules,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = normalize(next)
    },
  }
}

test('默认配置与按 bot 覆盖合并：未覆盖 bot 跟随默认变更，已覆盖 bot 保持独立配置', () => {
  const botA = { platform: 'qq', botId: '10001', adapterInstance: 'adapter-onebot' }
  const botB = { platform: 'qq', botId: '10002', adapterInstance: 'adapter-onebot@b' }
  const keyA = botOverrideKey(botA.platform, botA.botId)
  const keyB = botOverrideKey(botB.platform, botB.botId)

  let cfg = normalize({
    voice: { enabled: true, engine: 'edge', voice: 'zh-CN-XiaoyiNeural', rate: '+0%' },
    botOverrides: {
      voice: {
        [keyA]: {
          adapterInstance: botA.adapterInstance,
          platform: botA.platform,
          botId: botA.botId,
          config: { voice: 'zh-CN-YunxiNeural', rate: '+10%' },
        },
        [keyB]: {
          adapterInstance: botB.adapterInstance,
          platform: botB.platform,
          botId: botB.botId,
          config: { enabled: false, voice: 'zh-CN-XiaoxiaoNeural' },
        },
      },
    },
  })

  const botC = { platform: 'qq', botId: '10003', adapterInstance: 'adapter-onebot@c' }
  assert.equal(configForBot(cfg, 'voice', botA).voice, 'zh-CN-YunxiNeural')
  assert.equal(configForBot(cfg, 'voice', botA).rate, '+10%')
  assert.equal(configForBot(cfg, 'voice', botA).enabled, true)

  assert.equal(configForBot(cfg, 'voice', botB).enabled, false)
  assert.equal(configForBot(cfg, 'voice', botB).voice, 'zh-CN-XiaoxiaoNeural')

  assert.equal(configForBot(cfg, 'voice', botC).voice, 'zh-CN-XiaoyiNeural')
  assert.equal(configForBot(cfg, 'voice', botC).rate, '+0%')

  cfg = normalize({ ...cfg, voice: { ...cfg.voice, voice: 'zh-CN-YunjianNeural', rate: '+5%' } })
  assert.equal(configForBot(cfg, 'voice', botC).voice, 'zh-CN-YunjianNeural')
  assert.equal(configForBot(cfg, 'voice', botC).rate, '+5%')
  assert.equal(configForBot(cfg, 'voice', botA).voice, 'zh-CN-YunxiNeural')
  assert.equal(configForBot(cfg, 'voice', botA).rate, '+10%')
})

test('botOverrides 密钥脱敏、面板回填还原与分文件持久化往返一致', (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-bot-override-files-'))
  const prevDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (prevDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prevDir
    cleanupDir(dir)
  })

  const key = botOverrideKey('qq', '20001')
  const schemas = new Map([
    [
      'demo-plugin',
      [
        { key: 'endpoint', type: 'text' },
        { key: 'apiKey', type: 'password' },
      ],
    ],
  ])
  const initial = normalize({
    botOverrides: {
      'demo-plugin': {
        [key]: {
          adapterInstance: 'adapter-onebot',
          platform: 'qq',
          botId: '20001',
          config: { endpoint: 'https://a.example', apiKey: 'secret-demo-key' },
        },
      },
      voice: {
        [key]: {
          adapterInstance: 'adapter-onebot',
          platform: 'qq',
          botId: '20001',
          config: {
            fishApiKey: 'fish-secret-123',
            keyPools: {
              volcano: {
                strategy: 'balanced',
                accounts: [{ id: 'vk-1', name: '主 key', apiKey: 'volcano-secret-456' }],
              },
            },
          },
        },
      },
    },
  })

  const masked = publicConfig(initial, schemas)
  assert.equal(masked.botOverrides['demo-plugin'][key].config.apiKey, '')
  assert.equal(masked.botOverrides['demo-plugin'][key].config.apiKeySet, true)
  assert.equal(masked.botOverrides.voice[key].config.fishApiKey, '')
  assert.equal(masked.botOverrides.voice[key].config.fishApiKeySet, true)
  assert.equal(masked.botOverrides.voice[key].config.keyPools.volcano.accounts[0].apiKey, '')
  assert.equal(masked.botOverrides.voice[key].config.keyPools.volcano.accounts[0].apiKeySet, true)

  const edited = mergeFromPanel(
    initial,
    {
      botOverrides: {
        'demo-plugin': {
          [key]: {
            adapterInstance: 'adapter-onebot',
            platform: 'qq',
            botId: '20001',
            config: { endpoint: 'https://b.example', apiKey: '' },
          },
        },
        voice: {
          [key]: {
            adapterInstance: 'adapter-onebot',
            platform: 'qq',
            botId: '20001',
            config: {
              fishApiKey: '',
              keyPools: {
                volcano: {
                  strategy: 'balanced',
                  accounts: [{ id: 'vk-1', name: '主 key 更新', apiKey: '' }],
                },
              },
            },
          },
        },
      },
    },
    schemas,
  )
  assert.equal(edited.botOverrides['demo-plugin'][key].config.endpoint, 'https://b.example')
  assert.equal(edited.botOverrides['demo-plugin'][key].config.apiKey, 'secret-demo-key')
  assert.equal(edited.botOverrides.voice[key].config.fishApiKey, 'fish-secret-123')
  assert.equal(
    edited.botOverrides.voice[key].config.keyPools.volcano.accounts[0].apiKey,
    'volcano-secret-456',
  )

  writeSettings(edited, initial)
  const reloaded = normalize(readSettings())
  assert.equal(reloaded.botOverrides['demo-plugin'][key].config.apiKey, 'secret-demo-key')
  assert.equal(reloaded.botOverrides.voice[key].config.fishApiKey, 'fish-secret-123')
  assert.equal(
    reloaded.botOverrides.voice[key].config.keyPools.volcano.accounts[0].apiKey,
    'volcano-secret-456',
  )
})

test('Cordis botScope 并发运行时隔离：独立队列、状态、目录与作用域释放互不串扰', async (t) => {
  let capturedCtx
  const pluginConfig = Schema.object({
    prefix: Schema.string().default('default'),
    delayMs: Schema.number().default(10),
  })
  const keyA = botOverrideKey('qq', '30001')
  const keyB = botOverrideKey('qq', '30002')
  const f = makeKernelFixture(t, {
    builtins: [
      {
        id: 'worker-plugin',
        name: 'Worker',
        config: pluginConfig,
        apply(ctx) {
          capturedCtx = ctx
        },
      },
    ],
    initialConfig: {
      ext: { 'worker-plugin': { prefix: 'shared', delayMs: 5 } },
      botOverrides: {
        'worker-plugin': {
          [keyA]: {
            adapterInstance: 'adapter-onebot',
            platform: 'qq',
            botId: '30001',
            config: { prefix: 'botA' },
          },
          [keyB]: {
            adapterInstance: 'adapter-onebot@b',
            platform: 'qq',
            botId: '30002',
            config: { prefix: 'botB' },
          },
        },
      },
    },
  })
  await f.modules.boot()
  assert.ok(capturedCtx)

  const botA = { platform: 'qq', botId: '30001', adapterInstance: 'adapter-onebot' }
  const botB = { platform: 'qq', botId: '30002', adapterInstance: 'adapter-onebot@b' }
  const botC = { platform: 'qq', botId: '30003', adapterInstance: 'adapter-onebot@c' }

  assert.equal(capturedCtx.configForBot(botA).prefix, 'botA')
  assert.equal(capturedCtx.configForBot(botB).prefix, 'botB')
  assert.equal(capturedCtx.configForBot(botC).prefix, 'shared')

  const scopeA = capturedCtx.botScope(botA)
  const scopeB = capturedCtx.botScope(botB)
  assert.notEqual(scopeA.dataDir(), scopeB.dataDir())
  assert.notEqual(scopeA.tempDir(), scopeB.tempDir())
  assert.equal(scopeA.ctx.config.prefix, 'botA')
  assert.equal(scopeB.ctx.config.prefix, 'botB')

  const failure = new Error('tts failed')
  await assert.rejects(
    scopeA.enqueue(() => Promise.reject(failure), { queue: 'tts' }),
    (error) => error === failure,
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(await scopeA.enqueue(() => 'recovered', { queue: 'tts' }), 'recovered')

  const disposed = []
  const stateA = capturedCtx.forBot(botA, () => ({ owner: 'A', hits: 0 }), {
    key: 'bucket',
    dispose: (s) => disposed.push(s.owner),
  })
  const stateB = capturedCtx.forBot(botB, () => ({ owner: 'B', hits: 0 }), {
    key: 'bucket',
    dispose: (s) => disposed.push(s.owner),
  })
  assert.notEqual(stateA, stateB)

  const timeline = []
  await Promise.all([
    scopeA.enqueue(
      async () => {
        timeline.push('A1-start')
        await delay(35)
        stateA.hits += 1
        timeline.push('A1-end')
      },
      { queue: 'work' },
    ),
    scopeA.enqueue(
      async () => {
        timeline.push('A2-start')
        stateA.hits += 1
        timeline.push('A2-end')
      },
      { queue: 'work' },
    ),
    scopeB.enqueue(
      async () => {
        timeline.push('B1-start')
        await delay(5)
        stateB.hits += 1
        timeline.push('B1-end')
      },
      { queue: 'work' },
    ),
  ])

  assert.equal(stateA.hits, 2)
  assert.equal(stateB.hits, 1)
  assert.ok(timeline.indexOf('A1-end') < timeline.indexOf('A2-start'), '同一 bot 队列应串行')
  assert.ok(timeline.indexOf('B1-end') < timeline.indexOf('A1-end'), '不同 bot 队列应并发互不阻塞')

  f.modules.disposeBotScopes({ adapterInstance: 'adapter-onebot' })
  assert.equal(scopeA.signal.aborted, true)
  assert.equal(scopeB.signal.aborted, false)
  assert.deepEqual(disposed, ['A'])
})

test('内置核心模块锁定不可关闭/卸载，适配器拒绝 botOverrides，且单 bot 功能开关独立生效', async (t) => {
  const adapterConfig = Schema.object({ token: Schema.string().default('') })
  const f = makeKernelFixture(t, {
    builtins: [
      { ...voiceMod, id: 'voice' },
      { ...moodMod, id: 'mood' },
      { id: 'memory', name: '记忆', apply() {} },
      { id: 'chat-tools', name: '聊天工具', apply() {} },
      { id: 'image-recovery', name: '识图恢复', apply() {} },
      {
        id: 'adapter-demo',
        name: '示例适配器',
        kind: 'adapter',
        config: adapterConfig,
        apply() {},
      },
    ],
  })
  await f.modules.boot()

  const statuses = f.modules.status()
  for (const id of ['mood', 'memory', 'chat-tools', 'image-recovery']) {
    const row = statuses.find((item) => item.id === id)
    assert.equal(row?.locked, true, `${id} 应标记为锁定核心模块`)
    assert.equal(f.modules.isCoreModule(id), true)
    const uninstallRes = await f.modules.setBuiltinInstalled(id, false)
    assert.equal(uninstallRes.ok, false, `${id} 不应允许卸载`)
  }
  assert.equal(
    f.modules.builtinInventory().some((item) => ['mood', 'memory'].includes(item.id)),
    false,
  )

  const http = makeHttpMock()
  registerConfigRoutes({
    bootId: 'boot-1',
    archiveSessions: async () => {},
    resumeSessions: () => {},
    http,
    getConfig: f.getConfig,
    setConfig: f.setConfig,
    mods: f.modules,
    log: silent,
    hub: { setConfig() {} },
    overview: () => ({ ok: true }),
    connections: () => [],
  })

  assert.equal(f.modules.isCoreModule('voice'), false)
  const toggleVoice = (enabled) => http.call('/save', { body: { modules: { voice: { enabled } } } })
  assert.equal((await toggleVoice(false)).ok, true)
  assert.equal((await toggleVoice(true)).ok, true)
  for (const id of ['mood', 'memory', 'chat-tools', 'image-recovery']) {
    const res = await http.call('/save', { body: { modules: { [id]: { enabled: false } } } })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'core_module_locked', `${id} 关闭请求应被拒绝`)
  }

  const key = botOverrideKey('qq', '40001')
  const adapterRes = await http.call('/save', {
    body: {
      botOverrides: {
        'adapter-demo': {
          [key]: {
            adapterInstance: 'adapter-demo',
            platform: 'qq',
            botId: '40001',
            config: { token: 'abc' },
          },
        },
      },
    },
  })
  assert.equal(adapterRes.ok, false)
  assert.equal(adapterRes.code, 'invalid_plugin_settings')

  const perBotRes = await http.call('/save', {
    body: {
      botOverrides: {
        voice: {
          [key]: {
            adapterInstance: 'adapter-demo',
            platform: 'qq',
            botId: '40001',
            config: { enabled: false, voice: 'zh-CN-YunxiNeural' },
          },
        },
        mood: {
          [key]: {
            adapterInstance: 'adapter-demo',
            platform: 'qq',
            botId: '40001',
            config: { enabled: false },
          },
        },
        memory: {
          [key]: {
            adapterInstance: 'adapter-demo',
            platform: 'qq',
            botId: '40001',
            config: { enabled: false },
          },
        },
      },
    },
  })
  assert.equal(perBotRes.ok, true)
  const botRef = { platform: 'qq', botId: '40001', adapterInstance: 'adapter-demo' }
  assert.equal(configForBot(f.getConfig(), 'voice', botRef).enabled, false)
  assert.equal(configForBot(f.getConfig(), 'mood', botRef).enabled, false)
  assert.equal(configForBot(f.getConfig(), 'memory', botRef).enabled, false)
  assert.equal(
    configForBot(f.getConfig(), 'mood', { platform: 'qq', botId: '40002' }).enabled,
    true,
  )
  assert.equal(
    configForBot(f.getConfig(), 'memory', { platform: 'qq', botId: '40002' }).enabled,
    true,
  )
})

test('适配器生命周期绑定：停用或机器人掉线保留 botOverrides，仅删除适配器实例时清理并释放作用域', async (t) => {
  const keyA = botOverrideKey('qq', '50001')
  const keyB = botOverrideKey('qq', '50002')
  let workerCtx
  let adapterInstancesSeen = []

  const f = makeKernelFixture(t, {
    builtins: [
      {
        id: 'adapter-demo',
        name: '示例适配器',
        kind: 'adapter',
        reusable: true,
        config: Schema.object({ label: Schema.string().default('base') }),
        apply(_ctx, cfg) {
          adapterInstancesSeen.push(cfg?.label || 'base')
        },
      },
      {
        id: 'worker-plugin',
        name: 'Worker',
        config: Schema.object({ tag: Schema.string().default('default') }),
        apply(ctx) {
          workerCtx = ctx
        },
      },
    ],
    initialConfig: {
      ext: {
        'adapter-demo': {
          label: 'main',
          instances: [{ id: 'sub', label: 'secondary', config: { label: 'sub' } }],
        },
      },
      botOverrides: {
        'worker-plugin': {
          [keyA]: {
            adapterInstance: 'adapter-demo',
            platform: 'qq',
            botId: '50001',
            config: { tag: 'main-tag' },
          },
          [keyB]: {
            adapterInstance: 'adapter-demo@sub',
            platform: 'qq',
            botId: '50002',
            config: { tag: 'sub-tag' },
          },
        },
      },
    },
  })
  await f.modules.boot()
  assert.deepEqual(adapterInstancesSeen.sort(), ['main', 'sub'])

  const scopeA = workerCtx.botScope({
    platform: 'qq',
    botId: '50001',
    adapterInstance: 'adapter-demo',
  })
  const scopeB = workerCtx.botScope({
    platform: 'qq',
    botId: '50002',
    adapterInstance: 'adapter-demo@sub',
  })

  f.setConfig({
    ...f.getConfig(),
    modules: { ...f.getConfig().modules, 'adapter-demo': { enabled: false } },
  })
  await f.modules.sync()
  assert.equal(f.getConfig().botOverrides['worker-plugin'][keyA].config.tag, 'main-tag')
  assert.equal(f.getConfig().botOverrides['worker-plugin'][keyB].config.tag, 'sub-tag')

  f.setConfig({
    ...f.getConfig(),
    modules: { ...f.getConfig().modules, 'adapter-demo': { enabled: true } },
  })
  await f.modules.sync()

  const http = makeHttpMock()
  registerConnectionRoutes({
    http,
    getConfig: f.getConfig,
    setConfig: f.setConfig,
    mods: f.modules,
    adapterRegistry: {
      connections: () => [
        { instance: 'adapter-demo', platform: 'qq', id: '50001', status: 'offline' },
        { instance: 'adapter-demo@sub', platform: 'qq', id: '50002', status: 'offline' },
      ],
    },
    onReloadError: () => {},
  })

  const removeRes = await http.call('/panel/connect/remove', {
    body: { instance: 'adapter-demo@sub' },
  })
  assert.equal(removeRes.ok, true)
  assert.equal(f.getConfig().botOverrides['worker-plugin'][keyA]?.config?.tag, 'main-tag')
  assert.equal(f.getConfig().botOverrides['worker-plugin'][keyB], undefined)
  assert.equal(scopeA.signal.aborted, false)
  assert.equal(scopeB.signal.aborted, true)

  const pruned = pruneBotOverridesForAdapter(f.getConfig().botOverrides, {
    adapterInstance: 'adapter-demo',
  })
  assert.deepEqual(pruned, {})
})

test('共享同一人格的两个 bot：Voice 队列/配置、Mood 状态文件、Memory 分库全面隔离', async (t) => {
  const botA = { platform: 'qq', botId: '60001', adapterInstance: 'adapter-onebot' }
  const botB = { platform: 'qq', botId: '60002', adapterInstance: 'adapter-onebot@b' }
  const keyA = botOverrideKey(botA.platform, botA.botId)
  const keyB = botOverrideKey(botB.platform, botB.botId)

  const localCalls = []
  const f = makeKernelFixture(t, {
    builtins: [
      {
        id: 'fake-local',
        name: 'Fake Local',
        apply(ctx) {
          ctx.provide('local-scripts', {
            active: (name) => name === 'tts',
            async call(_name, payload) {
              localCalls.push(payload)
              const targetDir = ctx.tempDir('fake-tts')
              mkdirSync(targetDir, { recursive: true })
              const file = join(
                targetDir,
                `${payload.bot?.botId || 'default'}-${localCalls.length}.wav`,
              )
              writeFileSync(file, Buffer.from('RIFF0000WAVEfmt '))
              return { file }
            },
          })
        },
      },
      { ...voiceMod, id: 'voice' },
      { ...moodMod, id: 'mood' },
    ],
    initialConfig: {
      voice: { enabled: true, engine: 'edge', voice: 'zh-CN-XiaoyiNeural' },
      mood: { enabled: true },
      persona: {
        active: 'shared-persona',
        bindings: [
          { platform: 'qq', botId: '60001', persona: 'shared-persona' },
          { platform: 'qq', botId: '60002', persona: 'shared-persona' },
        ],
      },
      botOverrides: {
        voice: {
          [keyA]: {
            adapterInstance: botA.adapterInstance,
            platform: botA.platform,
            botId: botA.botId,
            config: { voice: 'zh-CN-YunxiNeural' },
          },
        },
      },
    },
  })
  await f.modules.boot()

  const voiceSvc = f.modules.use('voice')
  const [resA, resB] = await Promise.all([
    voiceSvc.speak('你好A', { bot: botA }),
    voiceSvc.speak('你好B', { bot: botB }),
  ])
  assert.equal(resA.engine, 'local')
  assert.equal(resB.engine, 'local')
  assert.equal(localCalls.length, 2)
  assert.deepEqual(localCalls.map((c) => c.bot?.botId).sort(), ['60001', '60002'])
  assert.equal(configForBot(f.getConfig(), 'voice', botA).voice, 'zh-CN-YunxiNeural')
  assert.equal(configForBot(f.getConfig(), 'voice', botB).voice, 'zh-CN-XiaoyiNeural')

  const moodSvc = f.modules.use('mood')
  moodSvc.nudge(25, 'botA 收到礼物', '', botA)
  moodSvc.nudge(-30, 'botB 淋雨了', '', botB)
  assert.ok(moodSvc.current(botA) > moodSvc.current(botB))
  assert.equal(moodSvc.state(botA).reason, 'botA 收到礼物')
  assert.equal(moodSvc.state(botB).reason, 'botB 淋雨了')

  const db = await testDatabase(t)
  const memCfg = normalize({
    owners: [{ platform: 'qq', botId: '60001', userId: '90001' }],
    memory: { enabled: true, dailyConsolidate: false },
  })
  const routes = new Map()
  const memSvc = await applyMemory(
    {
      ...hostCtx({ hub: {} }),
      database: db,
      dataDir: (...parts) => {
        const p = join(f.dir, 'modules-data', 'memory', ...parts)
        mkdirSync(p, { recursive: true })
        return p
      },
      config: memCfg.memory,
      root: { config: memCfg, read: () => memCfg },
      logger: silent,
      harness: {},
      tool() {},
      on() {},
      setInterval() {},
      prompt: { section() {}, context() {}, append() {} },
      provide() {},
      private: () => ({
        command: () => ({
          alias() {
            return this
          },
          description() {
            return this
          },
          action() {
            return this
          },
        }),
        middleware() {},
      }),
      server: {
        get: (p, fn) => routes.set(`GET ${p}`, fn),
        post: (p, fn) => routes.set(`POST ${p}`, fn),
        body: async (req) => req.body || {},
        query: (req) => req.query || {},
      },
    },
    {},
  )

  const addRoute = routes.get('POST /memory/add')
  const listRoute = routes.get('GET /memories')
  assert.ok(addRoute && listRoute)

  await addRoute({
    body: { text: 'botA 记住主人喜欢红茶', about: '90001' },
    query: { platform: 'qq', botId: '60001' },
  })
  await addRoute({
    body: { text: 'botB 记住主人喜欢冰美式', about: '90001' },
    query: { platform: 'qq', botId: '60002' },
  })

  const listA = await listRoute({ query: { platform: 'qq', botId: '60001' } })
  const listB = await listRoute({ query: { platform: 'qq', botId: '60002' } })
  assert.ok(listA.items.some((item) => item.text.includes('红茶')))
  assert.ok(!listA.items.some((item) => item.text.includes('冰美式')))
  assert.ok(listB.items.some((item) => item.text.includes('冰美式')))
  assert.ok(!listB.items.some((item) => item.text.includes('红茶')))

  memSvc.close?.()
})

test('运行时按当前 BOT 自动解析插件配置：bv-parse 读取 settings.template 与 ctx.config 在 QQ/Telegram 自动隔离（含离线适配器实例绑定）', async (t) => {
  const defaultTpl =
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p=1&autoplay=true'
  const qqTpl = '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p=1'

  const offlineQqKey = botOverrideKey('qq', 'adapter-onebot')
  const pipeline = new Pipeline({ commandPrefixes: ['/'] })
  const eventSeen = []

  const f = makeKernelFixture(t, {
    core: {
      pipeline,
      adapters: {
        instanceOf(platform, botId) {
          if (platform === 'qq' && botId === '10001') return 'adapter-onebot'
          if (platform === 'telegram' && botId === 'tg-bot-1') return 'adapter-telegram'
          return undefined
        },
      },
    },
    builtins: [
      {
        id: 'bv-parse',
        name: 'BV 号解析',
        config: Schema.object({
          mode: Schema.union(['仅指令', '仅中间件', '指令加中间件']).default('指令加中间件'),
          command: Schema.string().default('bv'),
          template: Schema.string().default(defaultTpl),
        }),
        apply(ctx, settings) {
          const reply = (id) => (settings.template || defaultTpl).replaceAll('{{BV}}', id)
          ctx.middleware(async (session, next) => {
            const m = /\b(BV[0-9A-Za-z]{10})\b/.exec(String(session.content || ''))
            if (!m) return next()
            await session.send(reply(m[1]))
          })
          ctx.command('bv <id:string>').action(async ({ session }, value) => {
            await session.send(reply(String(value || '')))
          })
          ctx.on('demo/ping', (session) => {
            eventSeen.push({ platform: session.platform, tpl: ctx.config.template })
          })
          ctx.tool(
            () => ({
              name: 'bv_inspect_tpl',
              description: 'inspect active bot template',
              parameters: { type: 'object', properties: {} },
              execute: async () => ctx.config.template,
            }),
            ['bv_inspect_tpl'],
          )
        },
      },
    ],
    initialConfig: {
      ext: {
        'bv-parse': { mode: '指令加中间件', command: 'bv', template: defaultTpl },
      },
      botOverrides: {
        'bv-parse': {
          [offlineQqKey]: {
            adapterInstance: 'adapter-onebot',
            platform: 'qq',
            botId: 'adapter-onebot',
            config: { template: qqTpl },
          },
        },
      },
    },
  })
  await f.modules.boot()

  const sentQq = []
  const sentTg = []
  const qqSession = {
    platform: 'qq',
    selfId: '10001',
    bot: { platform: 'qq', id: '10001', selfId: '10001' },
    type: 'private',
    userId: 'u1',
    channelId: 'c1',
    content: '看看 BV1xx411c7mD',
    authority: 1,
    async send(msg) {
      sentQq.push(String(msg))
    },
  }
  const tgSession = {
    platform: 'telegram',
    selfId: 'tg-bot-1',
    bot: { platform: 'telegram', id: 'tg-bot-1', selfId: 'tg-bot-1' },
    type: 'private',
    userId: 'u2',
    channelId: 'c2',
    content: '看看 BV1xx411c7mD',
    authority: 1,
    async send(msg) {
      sentTg.push(String(msg))
    },
  }

  await pipeline.dispatch(qqSession)
  await pipeline.dispatch(tgSession)
  assert.equal(
    sentQq[0],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1xx411c7mD&p=1',
  )
  assert.equal(
    sentTg[0],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1xx411c7mD&p=1&autoplay=true',
  )

  await pipeline.execute(qqSession, 'bv BV1AB411c7mD')
  await pipeline.execute(tgSession, 'bv BV1AB411c7mD')
  assert.equal(
    sentQq[1],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1AB411c7mD&p=1',
  )
  assert.equal(
    sentTg[1],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1AB411c7mD&p=1&autoplay=true',
  )

  f.modules.emit('demo/ping', qqSession)
  f.modules.emit('demo/ping', tgSession)
  assert.deepEqual(eventSeen, [
    { platform: 'qq', tpl: qqTpl },
    { platform: 'telegram', tpl: defaultTpl },
  ])

  const [qqTool] = f.modules.buildTools({ target: { platform: 'qq', botId: '10001' } })
  const [tgTool] = f.modules.buildTools({ target: { platform: 'telegram', botId: 'tg-bot-1' } })
  assert.equal(await qqTool.execute({}), qqTpl)
  assert.equal(await tgTool.execute({}), defaultTpl)
})

test('前端适配器作用域入口：移除恢复默认按钮、替换为作用于适配器选择器，且作用域草稿编辑与删除正确落盘', () => {
  const pluginControlsSource = readFileSync(
    new URL('../../client/core/ui/PluginControls.tsx', import.meta.url),
    'utf8',
  )
  const panelSource = readFileSync(new URL('../../client/shell/Panel.tsx', import.meta.url), 'utf8')
  const botScopeSource = readFileSync(
    new URL('../../client/tabs/system/BotScopeBar.tsx', import.meta.url),
    'utf8',
  )

  assert.ok(
    !pluginControlsSource.includes('恢复默认配置项'),
    'PluginControls 不应保留「恢复默认配置项」按钮',
  )
  assert.ok(!pluginControlsSource.includes('内置核心'), '内置锁定插件不显示「内置核心」文案')
  assert.ok(panelSource.includes('AdapterScopeStrip'), 'Panel 应在大标题下方渲染 AdapterScopeStrip')
  assert.ok(botScopeSource.includes('全部适配器'), '默认标签应为「全部适配器」')
  assert.ok(botScopeSource.includes('为适配器单独配置'), '应支持为适配器添加单独配置')

  assert.equal(supportsAdapterScope({ id: 'bv-parse', kind: 'plugin' }), true)
  assert.equal(supportsAdapterScope({ id: 'voice', kind: 'plugin', locked: true }), true)
  assert.equal(supportsAdapterScope({ id: 'persona', kind: 'plugin', botScoped: false }), false)
  assert.equal(supportsAdapterScope({ id: 'adapter-onebot', kind: 'adapter' }), false)
  assert.equal(supportsAdapterScope({ id: 'database-sqlite', databaseBackend: true }), false)
  assert.equal(supportsAdapterScope({ id: 'bv-parse', kind: 'plugin' }, 'inst1'), false)

  const offlineKey = botOverrideKey('qq', 'adapter-onebot')
  const st = {
    connections: [
      {
        instanceId: 'adapter-onebot',
        platform: 'qq',
        id: '10001',
        selfId: '10001',
        nickname: '主号',
        status: 'online',
        enabled: true,
      },
      {
        instanceId: 'adapter-telegram',
        platform: 'telegram',
        id: 'adapter-telegram',
        selfId: '',
        status: 'offline',
        stage: 'disabled',
        enabled: false,
        reason: '已停用',
      },
    ],
    modules: [
      { id: 'adapter-onebot', kind: 'adapter' },
      { id: 'adapter-telegram', kind: 'adapter' },
      { id: 'adapter-iirose', kind: 'adapter', name: '蔷薇花园' },
    ],
    config: {},
  }
  const draft = {
    voice: { enabled: true, voice: 'zh-CN-XiaoyiNeural' },
    ext: { 'bv-parse': { template: 'global&autoplay=true' } },
    botOverrides: {
      'bv-parse': {
        [offlineKey]: {
          adapterInstance: 'adapter-onebot',
          platform: 'qq',
          botId: 'adapter-onebot',
          config: { template: 'qq-only' },
        },
      },
    },
  }
  const options = collectBotScopeOptions(st, draft, 'bv-parse')
  assert.equal(options.length, 2, '只应列出已配置的两个适配器，不应列出未配置的 adapter-iirose')
  const qqOpt = options.find((o) => o.adapterInstance === 'adapter-onebot')
  const tgOpt = options.find((o) => o.adapterInstance === 'adapter-telegram')
  assert.ok(qqOpt && tgOpt)
  assert.equal(qqOpt.key, offlineKey, '上线后应自动复用离线时保存的覆盖键避免重复项')
  assert.equal(qqOpt.hasOverride, true)
  assert.equal(tgOpt.hasOverride, false)
  assert.ok(tgOpt.label.includes('已停用'))

  const voiceOptions = collectBotScopeOptions(st, draft, 'voice', [tgOpt.key])
  const activeTg = voiceOptions.find((o) => o.key === tgOpt.key)
  assert.equal(activeTg.added, true)
  const scopedDraft = buildScopedDraft(draft, 'voice', activeTg)
  const updated = applyScopedDraftUpdate(
    draft,
    { ...scopedDraft, voice: { ...scopedDraft.voice, voice: 'en-US-JennyNeural' } },
    'voice',
    activeTg,
  )
  assert.equal(updated.voice.voice, 'zh-CN-XiaoyiNeural', '全局默认配置不应被改写')
  assert.equal(updated.botOverrides.voice[activeTg.key].config.voice, 'en-US-JennyNeural')
  const scopedDefaults = buildScopedFieldDefaults(
    { voice: { enabled: false, voice: 'schema-default' } },
    draft,
    'voice',
    activeTg,
  )
  assert.equal(
    scopedDefaults.voice.voice,
    'zh-CN-XiaoyiNeural',
    '作用域内字段默认值应指向全局默认以便单项还原',
  )

  const reverted = applyScopedDraftUpdate(
    updated,
    { ...buildScopedDraft(updated, 'voice', activeTg), voice: { ...updated.voice } },
    'voice',
    activeTg,
  )
  assert.equal(reverted.botOverrides.voice, undefined)

  const savedBefore = normalize({
    botOverrides: {
      'bv-parse': {
        [offlineKey]: {
          adapterInstance: 'adapter-onebot',
          platform: 'qq',
          botId: 'adapter-onebot',
          config: { template: 'qq-only' },
        },
      },
    },
  })
  const afterClear = mergeFromPanel(savedBefore, { botOverrides: { 'bv-parse': null } })
  assert.equal(afterClear.botOverrides['bv-parse'], undefined)
})

test('隔离运行方案保留登录与人格边界，重启后遗忘覆盖未再次使用的分区', async t => {
  const f = makeKernelFixture(t)
  const database = await testDatabase(t)
  const ref = { platform: 'qq', botId: 'work' }
  const bot = { id: ref.botId, platform: ref.platform, selfId: 'first', status: 'online' }
  const userId = '10002'
  const chat = { kind: 'private', chatId: 'private:10002#qq/work', userId }
  const cfg = normalize({ persona: { current: 'fish' }, memory: { enabled: true } })
  let profile = ''
  const services = new Map()
  const dataDir = (...parts) => {
    const path = join(f.dir, 'memory', ...parts)
    mkdirSync(path, { recursive: true })
    return path
  }
  const start = async () => {
    const cache = new Map()
    const callbacks = []
    const svc = await applyMemory({
      ...hostCtx({ hub: {}, bots: { get: () => bot, list: () => [bot] } }),
      database, dataDir, config: cfg.memory, root: { config: cfg }, logger: silent, harness: {},
      forBot(target, make, options) {
        const key = JSON.stringify([target.platform, target.botId, ...(profile ? [profile] : [])])
        const id = key + options.key
        if (!cache.has(id)) {
          const entry = make({ key, dataDir: () => dataDir('bots', 'qq', 'work', profile), config: cfg.memory })
          cache.set(id, entry)
          callbacks.push(() => options.dispose(entry))
        }
        return cache.get(id)
      },
      provide(name, service) { services.set(name, service) },
      on(event, cb) { if (event === 'dispose') callbacks.push(cb) },
      tool() {}, setInterval() {}, prompt: { section() {}, context() {}, append() {} },
      private: () => ({ command() { return this }, alias() { return this },
        description() { return this }, action() {}, middleware() {} }),
      server: { get() {}, post() {} },
    }, {})
    return { svc, close: () => callbacks.reverse().forEach(cb => cb()) }
  }
  let instance = await start()
  const store = () => instance.svc.forBot(ref)
  const add = text => store().add({ text, about: userId, source: 'panel', chatId: chat.chatId })
  const current = () => store().list('').filter(item => !item.invalidAt).map(item => item.text)
  await add('我喜欢乌龙茶')
  profile = 'music'
  assert.deepEqual(current(), [])
  await add('我喜欢乌龙茶和音乐')
  bot.selfId = 'other'
  assert.deepEqual(current(), [])
  await add('另一个账号的乌龙茶')
  instance.close()
  bot.selfId = 'first'
  profile = ''
  instance = await start()
  t.after(() => instance.close())
  assert.deepEqual(current(), ['我喜欢乌龙茶'])
  await instance.svc.handleCommand(chat, '忘掉乌龙茶', true)
  assert.deepEqual(current(), [])
  profile = 'music'
  assert.deepEqual(current(), [])
  bot.selfId = 'other'
  assert.deepEqual(current(), ['另一个账号的乌龙茶'])
  cfg.memory.enabled = false
  assert.equal((await add('不应保存的新事实')).ok, false)
  assert.equal(services.get('group-activity').brief(chat.chatId, 'other', 'fish'), '')
})
