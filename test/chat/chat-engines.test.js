import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createChatEngines } from '../../packages/app/runtime/chat-engine.ts'
import { createChatFacade } from '../../src/core/module/context/chat-facade.ts'
import { roomKey } from '../../src/core/bot/room.ts'

test('尚未接入机器人时，人物墙可以查询空的聊天历史', () => {
  const engines = createChatEngines({
    registry: { list: () => [] },
    create: () => assert.fail(),
    log: { info() {} },
  })
  const hub = Object.defineProperties({}, Object.getOwnPropertyDescriptors(engines.router))
  const facade = createChatFacade({ hub })
  assert.deepEqual(facade.chatLogDays(), [])
  assert.deepEqual(facade.chatLogOf('2026-11-28'), [])
  assert.equal(facade.chatLogRevision(), 0)
})

test('插件的会话时间线排除已撤回消息及其他机器人的流水', () => {
  const target = { platform: 'matrix', botId: 'home', type: 'private', id: 'alex' }
  const room = roomKey(target)
  const rows = [
    { chatId: room, text: '可见', selfId: 'bot', personaId: 'persona' },
    { chatId: room, text: '其他人格', selfId: 'bot', personaId: 'other' },
    { chatId: room, text: '换号', selfId: 'other', personaId: 'persona' },
    { chatId: room, text: '身份未知' },
    { chatId: room, text: '撤回', forgottenAt: 1 },
    { chatId: roomKey({ ...target, botId: 'work' }), text: '另一账号' },
  ]
  const bot = { platform: 'matrix', id: 'home' }
  const engine = createChatEngines({
    registry: { get: () => bot },
    log: { info() {} },
    create: () => ({
      chatLogOf: () => rows.splice(0),
      turnRunning: () => false,
      chatLogRevision: () => 0,
      roomArrival: () => 7,
    }),
  })
  const timeline = engine.timeline.read(target, 'bot', 'persona')
  assert.equal(timeline.arrival, 7)
  assert.deepEqual(timeline.messages.map((row) => row.text), ['可见'])
})

test('插件创建后接入和移除引擎，聊天状态和本轮发起人随宿主更新', () => {
  const core = {}
  const chat = createChatFacade(core)
  assert.equal(chat.available, false)
  assert.deepEqual(chat.turnSenders('s'), [])
  core.hub = {
    lastOwnerChatAt: 5,
    lastBotToOwner: { at: 9, text: '收到' },
    turnSenders: () => ['a'],
    speakersOf: () => ['a', 'b'],
  }
  assert.equal(chat.available, true)
  assert.deepEqual(chat.turnSenders('s'), ['a'])
  assert.deepEqual(chat.speakersOf('s'), ['a', 'b'])
  assert.equal(chat.lastOwnerChatAt, 5)
  assert.equal(chat.lastBotToOwner.text, '收到')
  core.hub = undefined
  assert.equal(chat.available, false)
  assert.equal(chat.lastOwnerChatAt, 0)
  assert.deepEqual(chat.speakersOf('s'), [])
})

test('每个机器人一个对话引擎，按房间键和会话路由', () => {
  const qq = { platform: 'qq', id: 'adapter-onebot', selfId: '1', status: 'online' }
  const tg = { platform: 'telegram', id: 'work', selfId: 'tg-bot', status: 'online' }
  const bots = [qq, tg]
  const made = []
  const create = (bot, scope) => {
    const calls = []
    const hub = {
      bot,
      scope,
      calls,
      sendText: (chatId, text) => {
        calls.push(['send', chatId, text])
        return true
      },
      onMessage: (session) => calls.push(['in', session.userId]),
      chatOfSession: (id) => (id === `${bot().platform}-s` ? 'x' : ''),
      turnSendersAllOwner: (id) => {
        calls.push(['owner', id])
        return scope.platform === 'qq'
      },
      onSessionEvent: () => calls.push(['event']),
      busy: () => false,
      dispose: () => calls.push(['dispose']),
    }
    made.push(hub)
    return hub
  }
  const engines = createChatEngines({
    registry: {
      get: (id, platform) => bots.find((b) => b.id === id && b.platform === platform),
      list: () => bots,
    },
    create,
    log: { info() {} },
  })
  const hub = engines.router
  const qqRoom = roomKey({ platform: 'qq', botId: qq.id, type: 'private', id: '42' })
  hub.sendText(qqRoom, 'hi')
  assert.equal(hub.sendText('private:42', 'legacy'), undefined)
  const tgRoom = roomKey({ platform: 'telegram', botId: 'work', type: 'private', id: '7' })
  assert.equal(tgRoom, 'private:7#telegram/work')
  hub.sendText(tgRoom, 'yo')
  hub.onMessage({ bot: tg, userId: '7' })
  assert.equal(made.length, 2)
  assert.deepEqual(made[0].scope, { platform: 'qq', botId: qq.id })
  assert.deepEqual(made[0].calls, [['send', qqRoom, 'hi']])
  assert.deepEqual(made[1].calls, [
    ['send', tgRoom, 'yo'],
    ['in', '7'],
  ])
  assert.equal(hub.turnSendersAllOwner('telegram-s'), false)
  assert.equal(hub.turnSendersAllOwner('qq-s'), true)
  hub.onSessionEvent({ id: 'z' }, {})
  assert.equal(
    made.every((h) => h.calls.some((c) => c[0] === 'event')),
    true,
  )
  hub.dispose()
  assert.equal(
    made.every((h) => h.calls.some((c) => c[0] === 'dispose')),
    true,
  )
})

test('沙盒先接入也不接管后台任务，指定沙盒的请求不会改投真实账号', async () => {
  const sandbox = { platform: 'sandbox', id: 'test', status: 'online' }
  const bots = [sandbox]
  const target = { platform: 'sandbox', botId: 'test', type: 'private', id: 'admin' }
  const room = roomKey(target)
  const calls = []
  const { router } = createChatEngines({
    registry: {
      list: () => bots,
      get: (id, platform) => bots.find((b) => b.id === id && b.platform === platform),
    },
    log: { info() {} },
    create: (_, scope) => ({
      scope,
      onMessage: () => calls.push('message:' + scope.platform),
      runSystemTurn: async () => calls.push('system:' + scope.platform),
      runSubagentTurn: async () => calls.push('subagent:' + scope.platform),
      subagentFor: () => async () => calls.push('plugin:' + scope.platform),
      systemSessionCooldown: () => scope.platform,
      runTurnInChat: () => calls.push('proactive:' + scope.platform),
    }),
  })
  router.onMessage({ bot: sandbox })
  await assert.rejects(router.runSystemTurn('autotelic', '复盘', 'test'), /非沙盒/)
  assert.equal(router.systemSessionCooldown('autotelic'), null)
  assert.throws(() => router.subagentFor('plugin')(), /聊天引擎/)
  bots.push({ platform: 'qq', id: 'live', status: 'online' })
  await assert.rejects(router.runRoomSystemTurn(room, 'test', 'title', 'prompt'), /沙盒/)
  await assert.rejects(router.runSystemTurn('test', 'title', 'prompt', { roomTarget: target }), /沙盒/)
  assert.equal((await router.runTurnInChat(room, 'test')).ok, false)
  assert.equal(router.roomSystemCooldown(room, 'test'), null)
  assert.equal(router.systemSessionCooldown('autotelic'), 'qq')
  await router.runSystemTurn('autotelic', '自驱', 'test')
  await router.runSubagentTurn('test', 'title', 'prompt')
  await router.subagentFor('plugin')()
  bots.pop()
  await assert.rejects(router.runSystemTurn('autotelic', '复盘', 'test'), /非沙盒/)
  assert.deepEqual(calls, ['message:sandbox', 'system:qq', 'subagent:qq', 'plugin:qq'])
})
