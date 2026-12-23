import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('沙盒：两群、普通私聊、主人和切换人格的实际模型输入', async t => {
  const old = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aura-privacy-'))
  process.env.AURABOT_DATA_DIR = root
  const fake = createFakeDsh({ brain: async ({ inputText, callTool }) => {
    if (inputText.includes('红标771')) return '<message>认识你很开心</message><glimpse kind="friend" text="和小河一起解开了灯谜"/>'
    if (inputText.includes('蓝标662')) return '<message>好的</message><glimpse kind="topic" text="插件发布推迟到周五"/>'
    if (inputText.includes('查蓝群')) {
      await callTool('aura-tool-group_activity', { group: 'blue' })
      await callTool('aura-tool-chat_history', { group: 'blue' })
    }
    return '<message>收到了</message>'
  } })
  t.after(async () => {
    await fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, workspaceDir: join(root, 'work'),
    owners: [{ platform: 'sandbox', userId: 'admin' }],
    inboundAccess: { limitPrivate: false },
    ownerLevel: 'full', chat: { maxInputWaitSec: 1, seedHistory: false },
    stickers: { enabled: false, collect: false }, voice: { enabled: false },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function wait(read) {
    for (let i = 0; i < 200; i++) {
      const result = await read()
      if (result) return result
      await delay(100)
    }
    assert.fail(JSON.stringify(fake.logs.slice(-8)).slice(-1300))
  }
  const url = await wait(async () => {
    const s = (await fake.call('/sandbox/status')).json()
    return s.connected && s.url
  })
  const self = (await (await fetch(url + '/_sandbox/state')).json()).self.name
  async function send(text, channelId = '', userId = 'admin') {
    const before = fake.turns.length
    const response = await fetch(url + '/_sandbox/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: channelId ? 'group' : 'private', channelId: channelId || userId, userId,
        text: (channelId ? '@' + self + ' ' : '') + text }) })
    assert.equal(response.status, 200)
    await wait(() => fake.turns.length > before)
    await delay(400)
    const turn = fake.turns.at(-1)
    return [turn.ctxText, turn.userText, turn.inputText, JSON.stringify(turn.toolCalls)].join('\n')
  }
  const red = await send('游戏红标771', 'red', '10001')
  assert.match(red, /<glimpse kind="friend"/)
  const sent = JSON.stringify((await (await fetch(url + '/_sandbox/state')).json()).messages)
  assert.match(sent, /认识你很开心/)
  assert.doesNotMatch(sent, /glimpse|小河|灯谜/)
  const list = (await fake.call('/memory/chats')).json()
  assert.ok(list.list?.some(c => c.glimpses.some(g => g.text.includes('灯谜'))), JSON.stringify(list).slice(0, 500))
  const chats = JSON.parse(readFileSync((await import('../../src/core/store/index.ts')).dataDir('sessions.json'), 'utf8')).chats
  assert.equal(chats['group:red#sandbox/sandbox-bot'].account.selfId, 'sandbox-bot')
  const blue = await send('插件蓝标662 测试房间密码 SAMPLE_ONLY', 'blue', '10002')
  assert.doesNotMatch(blue, /小河|灯谜|红标771|主人私聊可见的群动态/)
  const guest = await send('最近群里有动静吗', '', '10003')
  assert.match(guest, /友好互动/)
  assert.doesNotMatch(guest, /SAMPLE_ONLY|小河|灯谜|推迟到周五|蓝标662|红标771|主人私聊可见的群动态/)
  const owner = await send('最近群里有动静吗')
  assert.ok(owner.includes('主人私聊可见的群动态'), owner.slice(-1000))
  assert.match(owner, /"ID":"red"/)
  assert.match(owner, /"ID":"blue"/)
  assert.match(owner, /和小河一起解开了灯谜.*插件发布推迟到周五/)
  const allowed = await send('查蓝群，刚才具体说了什么')
  assert.match(JSON.stringify(fake.turns.at(-1).toolCalls), /SAMPLE_ONLY/)
  assert.ok(allowed.includes('蓝标662'), JSON.stringify(fake.turns.at(-1).toolCalls).slice(-500))
  const change = sharing => {
    const cfg = app.getConfig()
    app.setConfig({ ...cfg, memory: { ...cfg.memory, sharing } })
  }
  const historySession = fake.turns.at(-1).sessionId
  change('off')
  const denied = await send('查蓝群，刚才具体说了什么')
  assert.notEqual(fake.turns.at(-1).sessionId, historySession)
  assert.doesNotMatch(denied, /SAMPLE_ONLY|蓝标662|小河|灯谜|推迟到周五|"ID":"blue"/)
  change('owner')
  await send('红群另一个标记886', 'red', '10001')
  await send('再次看看群动态')
  const previous = fake.turns.at(-1).sessionId
  await fake.call('/persona/save', { id: 'xiaoxing', name: '小星', tags: [], body: '你是小星。' })
  assert.equal((await fake.call('/persona/use', { id: 'xiaoxing' })).json().ok, true)
  const switched = await send('刚刚那几个群呢')
  assert.notEqual(fake.turns.at(-1).sessionId, previous)
  assert.doesNotMatch(switched, /小河|灯谜|推迟到周五|红标771|蓝标662|"ID":"red"|技术开发/)
})
