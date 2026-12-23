import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize } from '../../src/core/config/index.ts'
import { createHub } from '../helpers/hub.js'
import { cleanupDir } from '../helpers/cleanup.js'

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate)
}

function setup(t, { presetIdOverride = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-autotelic-preset-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const fake = createFakeDsh({ brain: async () => '' })
  const cfg = normalize({
    enabled: true,
    workspaceDir: join(root, 'workspace'),
    ext: { autotelic: { presetIdOverride } },
  })
  const log = Object.fromEntries(
    ['info', 'warn', 'error', 'debug'].map((k) => [k, (...v) => fake.logs.push(v.join(' '))]),
  )
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log,
    onebot: {},
    buildTools: () => [],
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  const creates = []
  const create = fake.ctx.services.sessionController.create
  fake.ctx.services.sessionController.create = async (args) => {
    creates.push(args.agentPreset)
    const r = await create(args)
    const agent = fake.agents.get(r.sessionId)
    agent.followup = (message) => {
      fake.lastMessage = message
      return new Promise(() => {})
    }
    agent.cancel = () => {}
    agent.whenIdle = async () => {}
    return r
  }
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    cleanupDir(root)
  })
  const run = (opts = {}) =>
    hub.runSystemTurn('autotelic', '自驱测试', '想一想', { timeoutMs: 60_000, ...opts })
  const end = (agent, text = '好了') => {
    fake.emit('session/event', agent.session, {
      type: 'assistant/message',
      data: { turn: 1, message: { content: [{ type: 'text', text }] } },
    })
    fake.emit('session/event', agent.session, {
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    })
  }
  const lastAgent = () => [...fake.agents.values()].at(-1)
  return { fake, hub, creates, run, end, lastAgent }
}

test('开关关着（默认）：presetId 被忽略，照旧用 aurabot-social——行为完全不变', async (t) => {
  const s = setup(t, { presetIdOverride: false })
  const work = s.run({ presetId: 'aurabot-autotelic' })
  await settle()
  assert.deepEqual(s.creates, ['aurabot-social'], '没开覆盖开关就绝不换 preset')
  s.end(s.lastAgent())
  assert.equal(await work, '好了')
})

test('noTools 永远压过 presetId：纯文本回合不许借机拿到工具', async (t) => {
  const s = setup(t, { presetIdOverride: true })
  const work = s.run({ presetId: 'aurabot-autotelic', noTools: true })
  await settle()
  await work
  assert.deepEqual(s.creates, [], '任何预设都不应启动')
  assert.equal(s.fake.turns[0].request.tools, undefined)
})

test('开关开了：system:autotelic 会话拿到 aurabot-autotelic preset；连续两轮不重建会话', async (t) => {
  const s = setup(t, { presetIdOverride: true })
  const first = s.run({ presetId: 'aurabot-autotelic' })
  await settle()
  assert.deepEqual(s.creates, ['aurabot-autotelic'])
  const agent1 = s.lastAgent()
  s.end(agent1)
  assert.equal(await first, '好了')

  const second = s.run({ presetId: 'aurabot-autotelic' })
  await settle()
  assert.equal(s.creates.length, 1, '同一 chatId + 同 preset 不再新建会话')
  s.end(s.lastAgent())
  assert.equal(await second, '好了')
})

test('不带 presetId 的普通后台调用照旧拿 aurabot-social（回归：默认路径零变化）', async (t) => {
  const s = setup(t, { presetIdOverride: true })
  const work = s.run()
  await settle()
  assert.deepEqual(s.creates, ['aurabot-social'])
  s.end(s.lastAgent())
  await work
})

for (const presetIdOverride of [false, true]) {
  test('#792 纯推理拒绝工具响应并冷却，不回退到 Agent，指定预设=' + presetIdOverride, async t => {
    const s = setup(t, { presetIdOverride })
    const requests = []
    s.fake.ctx.llm.stream = async function* (request) {
      requests.push(request)
      yield { type: 'text-delta', text: '不应返回混合响应' }
      yield { type: 'block-end', block: { type: 'tool-call', name: 'cua_run_code' } }
    }
    const options = { level: 'full', noTools: true, key: 'workbench', maxOutputTokens: 731 }
    if (presetIdOverride) options.presetId = 'aurabot-autotelic'
    await assert.rejects(s.run(options), /拒绝模型的工具调用/)
    await assert.rejects(s.run(options), /冷却/)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].maxTokens, 731)
    assert.deepEqual(requests[0].tools ?? [], [])
    assert.doesNotMatch(requests[0].system, /aura-tool-|cua_run_code/)
    assert.equal(s.creates.length, 0)
  })
}
