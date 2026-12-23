import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../../packages/modules/local-diary/index.ts'
import { roomKey } from '../../src/core/bot/room.ts'
import { personaScope } from '../../src/persona/personas.ts'

const PLATFORM = 'onebot'
const BOT = 'bot-1'
const OWNER = '123456'
const ownerPrivate = roomKey({ platform: PLATFORM, botId: BOT, type: 'private', id: OWNER })
const otherPrivate = roomKey({ platform: PLATFORM, botId: BOT, type: 'private', id: '999999' })
const groupRoom = roomKey({ platform: PLATFORM, botId: BOT, type: 'group', id: '888888' })

function harness(rows = [], options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'local-diary-'))
  const routes = new Map()
  const memory = []
  let tickFn = null
  let toolBuilder = null
  let contextFn = null
  let ruleFn = null
  let cmdAction = null
  const prompts = []
  const scopes = new Map()
  const botConfig = { on: true, at: '23:30', catchUp: true, dir: '', mirror: true, inject: true, maxRows: 200, mainGroup: '', ...(options.botConfig || {}) }
  const bot = { platform: PLATFORM, id: BOT, selfId: '10001', status: 'online' }
  const rootConfig = {
    owners: [{ platform: PLATFORM, botId: BOT, userId: OWNER, role: 5 }],
    ...(options.persona ? { persona: options.persona } : {}),
  }
  const ctx = {
    root: { config: rootConfig },
    config: botConfig,
    dataDir: () => dataDir,
    bots: { list: () => [bot] },
    logger: { info() {}, warn() {}, error() {} },
    chat: {
      chatLogOf: () => rows,
      runSystemTurn: async (name, title, prompt, opts) => {
        prompts.push({ name, title, prompt, opts, persona: personaScope.getStore() })
        return '今天走了很多路，风很轻。\n想和主人一起看晚霞。\n愿望：和你一直在一起\n心愿：明天也好好吃饭'
      },
    },
    get: (name) => {
      if (name === 'memory') {
        return {
          add: async (input, ref) => memory.push({ input, ref }),
          forBot: () => ({ timeline: () => [{ title: '今天看到一只猫', at: Date.now() }] }),
        }
      }
      if (name === 'mood') return { label: () => '平静', state: () => ({ value: 66, label: '平静', emotionTop: [{ label: '安心' }] }) }
      return undefined
    },
    forBot: (ref, factory) => {
      if (scopes.has(ref.key)) return scopes.get(ref.key)
      const runtime = factory({
        platform: ref.platform,
        botId: ref.botId,
        key: ref.key,
        config: botConfig,
        ctx,
        dataDir: () => join(dataDir, 'bot'),
        enqueue: (fn) => fn(),
      })
      scopes.set(ref.key, runtime)
      return runtime
    },
    server: {
      get: (path, fn) => routes.set('GET ' + path, fn),
      post: (path, fn) => routes.set('POST ' + path, fn),
      query: (req) => req.query || {},
      body: async (req) => req.body || {},
      send: (res, status, data, mime) => {
        res.status = status
        res.data = data
        res.mime = mime
      },
    },
    prompt: { context: (_id, fn) => (contextFn = fn) },
    rule: (fn) => (ruleFn = fn),
    tool: (builder) => (toolBuilder = builder),
    defineTool: (t) => t,
    command: () => {
      const b = {
        alias: () => b,
        description: () => b,
        action: (fn) => ((cmdAction = fn), b),
      }
      return b
    },
    setInterval: (fn) => ((tickFn = fn), () => {}),
  }
  apply(ctx, botConfig)
  const call = async (method, path, req = {}) => {
    const res = {}
    const fn = routes.get(method + ' ' + path)
    assert.ok(fn, `route ${method} ${path} should be registered`)
    await fn({ query: req.query || {}, body: req.body || {}, ...req }, res)
    return res.data
  }
  return { ctx, dataDir, routes, memory, prompts, botConfig, call, get tickFn() { return tickFn }, get toolBuilder() { return toolBuilder }, get contextFn() { return contextFn }, get ruleFn() { return ruleFn }, get cmdAction() { return cmdAction } }
}

test('私人日记：手动写一篇会落盘、写记忆、可读可查', async () => {
  const now = new Date()
  const t = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime()
  const h = harness([
    { t: t(9, 5), chatId: groupRoom, who: 'other', text: '早上好呀' },
    { t: t(21, 30), chatId: ownerPrivate, who: 'other', text: '今晚的月亮很好看' },
    { t: t(21, 32), chatId: ownerPrivate, who: 'bot', text: '嗯，我也看到了' },
  ])
  try {
    const r = await h.call('POST', '/local-diary/run', { body: { platform: PLATFORM, botId: BOT } })
    assert.equal(r.ok, true, r.message)
    assert.equal(h.prompts.length, 1)
    assert.match(h.prompts[0].prompt, /今晚的月亮很好看/)
    assert.match(h.prompts[0].prompt, /【私聊 123456】/)
    assert.match(h.prompts[0].prompt, /21:32 我：嗯，我也看到了/)
    assert.equal(h.prompts[0].opts.noTools, true)
    assert.equal(h.prompts[0].opts.roomTarget.id, OWNER)

    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const diaryDir = join(h.dataDir, 'bot', 'diary')
    const files = readdirSync(diaryDir).filter((f) => f.endsWith('.md'))
    assert.equal(files.length, 1)
    const raw = readFileSync(join(diaryDir, files[0]), 'utf8')
    assert.match(raw, new RegExp(`date: ${day}`))
    assert.match(raw, /mood: "平静"/)
    assert.match(raw, /written: \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    assert.match(raw, /wishes: \["和你一直在一起","明天也好好吃饭"\]/)

    assert.equal(h.memory.length, 1)
    assert.deepEqual(h.memory[0].input.tags, ['私人日记', '愿望'])
    assert.equal(h.memory[0].input.source, 'diary')
    assert.match(h.memory[0].input.text, /那天我许的愿：和你一直在一起；明天也好好吃饭/)

    const status = await h.call('GET', '/local-diary/status', { query: { platform: PLATFORM, botId: BOT } })
    assert.equal(status.ok, true)
    assert.equal(status.count, 1)
    assert.equal(status.items[0].day, day)
    assert.equal(status.items[0].wishes.length, 2)

    const read = await h.call('POST', '/local-diary/read', { body: { platform: PLATFORM, botId: BOT, file: status.items[0].file } })
    assert.equal(read.ok, true)
    assert.match(read.body, /风很轻/)

    const scan = await h.call('POST', '/local-diary/rescan', { body: { platform: PLATFORM, botId: BOT } })
    assert.equal(scan.count, 1)
  } finally {
    rmSync(h.dataDir, { recursive: true, force: true })
  }
})

test('私人日记：注入、工具与规则只对主人私聊开放', async () => {
  const h = harness([])
  try {
    const r = await h.call('POST', '/local-diary/run', { body: { platform: PLATFORM, botId: BOT } })
    assert.equal(r.ok, true, r.message)
    const status = await h.call('GET', '/local-diary/status', { query: { platform: PLATFORM, botId: BOT } })
    const file = status.items[0].file

    const ctxText = h.contextFn({ chat: { chatId: ownerPrivate, kind: 'private' } })
    assert.match(ctxText, /你写过这些私人日记/)
    assert.match(ctxText, /风很轻/)
    assert.match(ctxText, /（平静）/)
    assert.equal(h.contextFn({ chat: { chatId: otherPrivate, kind: 'private' } }), '')
    assert.equal(h.contextFn({ chat: { chatId: groupRoom, kind: 'group' } }), '')

    const tools = h.toolBuilder({
      level: 'full',
      chat: { chatId: ownerPrivate, kind: 'private' },
      session: { authority: 5 },
    })
    assert.equal(tools.length, 1)
    assert.equal(tools[0].name, 'diary_read')
    const found = await tools[0].execute({ query: '风很轻' })
    assert.equal(found.ok, true)
    assert.match(found.message, /风很轻/)

    assert.deepEqual(
      h.toolBuilder({ level: 'full', chat: { chatId: otherPrivate, kind: 'private' }, session: { authority: 5 } }),
      [],
    )
    assert.deepEqual(
      h.toolBuilder({ level: 'full', chat: { chatId: groupRoom, kind: 'group' }, session: { authority: 5 } }),
      [],
    )
    assert.deepEqual(
      h.toolBuilder({ level: 'full', chat: { chatId: ownerPrivate, kind: 'private' }, session: { authority: 1 } }),
      [],
    )
    assert.match(h.ruleFn('private'), /私人日记/)
    assert.equal(h.ruleFn('group'), '')
  } finally {
    rmSync(h.dataDir, { recursive: true, force: true })
  }
})

test('私人日记：/日记 只允许主人私聊触发', async () => {
  const h = harness([])
  try {
    const sent = []
    const denied = await h.cmdAction({
      session: { isDirect: true, isPrivate: true, authority: 1, send: async (t) => sent.push(t) },
    })
    assert.match(denied, /只能在和主人的私聊里写/)
    assert.equal(sent.length, 0)

    await h.cmdAction({
      session: {
        isDirect: true,
        isPrivate: true,
        authority: 5,
        platform: PLATFORM,
        botId: BOT,
        send: async (t) => sent.push(t),
      },
    })
    assert.equal(sent.length, 1)
    assert.match(sent[0], /日记写好了：/)
    const status = await h.call('GET', '/local-diary/status', { query: { platform: PLATFORM, botId: BOT } })
    assert.equal(status.count, 1)
  } finally {
    rmSync(h.dataDir, { recursive: true, force: true })
  }
})

test('private diary timer runs as the bot-bound persona', async () => {
  const BOUND = 'persona-mx1l3c62'
  const h = harness([], {
    persona: {
      current: 'dafeiyu',
      bindings: [{ platform: PLATFORM, botId: BOT, persona: BOUND }],
    },
    botConfig: { at: '00:00', catchUp: false },
  })
  try {
    // The framework timer pins the global persona; the module must replace it with the bot binding.
    personaScope.run('dafeiyu', () => h.tickFn())
    for (let i = 0; i < 100 && h.memory.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(h.prompts.length, 1)
    assert.equal(h.prompts[0].persona, BOUND)
    assert.equal(h.prompts[0].opts.roomTarget.id, OWNER)
    assert.equal(h.memory.length, 1)
  } finally {
    rmSync(h.dataDir, { recursive: true, force: true })
  }
})

test('private diary timer falls back to the current persona without a bot binding', async () => {
  const h = harness([], {
    persona: { current: 'dafeiyu', bindings: [] },
    botConfig: { at: '00:00', catchUp: false },
  })
  try {
    personaScope.run('old-persona', () => h.tickFn())
    for (let i = 0; i < 100 && h.memory.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(h.prompts.length, 1)
    assert.equal(h.prompts[0].persona, 'dafeiyu')
    assert.equal(h.memory.length, 1)
  } finally {
    rmSync(h.dataDir, { recursive: true, force: true })
  }
})
