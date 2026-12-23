import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'

test('私聊后台续办使用原 session，拒绝伪造来源、跨会话和空白消息', async t => {
  const root = tempV2Dir(join(tmpdir(), 'aura-resume-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const owner = '10000001', selfId = '20000002'
  const room = 'private:' + owner + '#qq/adapter-onebot'
  const mock = await startMockOneBot({ selfId })
  const seen = []
  const fake = createFakeDsh({ brain: async ({ inputText, toolNames, callTool }) => {
    if (inputText.includes('后台续办')) {
      const tasks = await callTool('aura-tool-task', { action: 'status' })
      seen.push({ inputText, toolNames, tasks })
    }
    return '<message>已收到</message>'
  } })
  t.after(async () => {
    await fake.dispose()
    await mock.close()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(root)
  })
  const dir = join(root, 'modules', 'resume-probe')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'resume-probe', version: '1.0.0', type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(dir, 'index.mjs'), `
    export function apply(ctx) {
      let original, count = 0
      ctx.on('message-created', session => { original = session; count++ })
      ctx.server.get('/seen', () => ({ count }))
      ctx.server.post('/resume', async req => { const body = await ctx.server.body(req); return ctx.chat.runTurnInChat(body.room, '查询任务列表', {
        session: body.forged ? { userId: '10000001', authority: 5 } : original
      }) })
    }
  `)
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, setupDone: true,
    owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: owner }],
    inboundAccess: { privateUsers: [{ platform: 'qq', botId: 'adapter-onebot', id: owner }] },
    modules: { 'resume-probe': { enabled: true }, 'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] } },
    ext: { 'adapter-onebot': { selfId, httpEnabled: true, httpUrl: mock.httpUrl,
      wsUrl: mock.wsUrl, httpToken: mock.token, wsToken: mock.token } },
    chat: { inputWait: { mode: 'off' } },
  }))
  const host = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await host.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  async function until(fn) {
    for (let i = 0; i < 220; i++) {
      if (fn()) return
      await delay(100)
    }
    assert.fail('等待私聊回合超时')
  }
  await until(() => mock.connected())
  const push = (message_id, text) => mock.push({
    message_type: 'private', sub_type: 'friend', user_id: Number(owner), message_id,
    sender: { user_id: Number(owner), nickname: '测试' },
    message: [{ type: 'text', data: { text } }],
  })
  const empty = { message_type: 'private', sub_type: 'friend', user_id: Number(owner), raw_message: '' }
  mock.push({ ...empty, message_id: 10, message: [] })
  mock.push({ ...empty, message_id: 11, message: '' })
  push(1, '   ')
  push(2, '收到后请检查后台进度')
  await until(() => mock.calls.some(c => c.action === 'send_private_msg') && !host.hub.busy())
  const invoke = async body => (await fake.call('/ext/resume-probe/resume', body)).json()
  const count = (await fake.call('/ext/resume-probe/seen')).json()
  assert.equal(count.count, 1, JSON.stringify(count))
  assert.equal((await invoke({ room, forged: true })).ok, false)
  assert.equal((await invoke({ room: room.replace(owner, '10000002') })).ok, false)
  const result = await invoke({ room })
  assert.equal(result.ok, true, JSON.stringify(result))
  await until(() => seen.length === 1)
  assert.ok(seen[0].toolNames.includes('aura-tool-task'))
  assert.match(JSON.stringify(seen[0].tasks), /没有对应的任务/)
  assert.doesNotMatch(JSON.stringify(seen[0].tasks), /无法核验|缺少可核验|没有可核验|未确认|不能委派/)
})
