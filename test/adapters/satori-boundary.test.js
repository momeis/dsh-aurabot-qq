import assert from 'node:assert/strict'
import test from 'node:test'
import { AdapterRegistry } from '../../src/core/bot/adapter/registry.ts'
import { BotRegistry } from '../../src/core/bot/instance/registry.ts'
import { createSendEvents } from '../../src/core/bot/send-events.ts'
import { emitAdapterMessage, inboundFromEvent } from '../../src/core/message/satori/event.ts'
import { inboundSession } from '../../src/core/pipeline/session.ts'
import { inboundOf } from '../../packages/adapters/qq/onebot-v11/src/inbound.ts'

async function connect(t, early) {
  const received = []
  const registry = new AdapterRegistry({
    bots: new BotRegistry(),
    log() {},
    onSatori(bot, event, context) {
      const inbound = inboundFromEvent(event, context)
      received.push({ event, inbound, session: inboundSession(bot, inbound, undefined, undefined, 1, undefined, event) })
    },
    onMessage() { assert.fail('不应重复投递旧事件') },
  })
  let rt
  const handle = await registry.start({
    platform: 'qq', name: '测试',
    async connect(_, runtime) {
      rt = runtime
      early?.(runtime)
      return {
        platform: 'qq', id: 'instance', selfId: '9', status: 'online',
        supports: () => true, sendMessage: async () => ({}), sendPrivateMessage: async () => ({}),
      }
    },
  })
  t.after(() => handle.dispose())
  return { rt, received, handle }
}

test('OneBot 解码后以 Satori 资源投递，保留本群昵称、非文本元素和原始消息', async t => {
  const raw = {
    message_type: 'group', group_id: 123, group_name: '开发', message_id: 5, user_id: 7,
    sender: { nickname: 'Alice', card: '小明' }, time: 1700000000,
    message: [{ type: 'text', data: { text: '<hi>&' } }, { type: 'at', data: { qq: '9' } }],
  }
  const { received } = await connect(t, rt => emitAdapterMessage(rt, inboundOf(raw)))
  assert.equal(received.length, 1)
  const { event, inbound, session } = received[0]
  assert.equal(event.type, 'message-created')
  assert.equal(event.login.platform, 'qq')
  assert.equal(event.login.user.id, '9')
  assert.equal(event.user.name, 'Alice')
  assert.equal(event.member.nick, '小明')
  assert.equal(event.guild.id, '123')
  assert.equal(event.channel.name, '开发')
  assert.equal(event.message.id, '5')
  assert.match(event.message.content, /^&lt;hi&gt;&amp;<at /)
  assert.equal(event.timestamp, 1700000000000)
  assert.equal(inbound.userName, '小明')
  assert.equal(session.event, event)
  assert.equal(session.raw, raw)
  assert.equal(session.content, '<hi>&')
})

test('原生 Satori 私聊区分用户与频道，拒绝其他账号和已卸载连接的投递', async t => {
  const { rt, received, handle } = await connect(t)
  const event = {
    type: 'message-created', sn: 21, login: { platform: 'qq', user: { id: '9' } },
    channel: { id: 'dm-3', type: 1 }, user: { id: '3', is_bot: true },
    message: { id: 'm', content: 'hi &amp; <img src="https://example.com/a"/>', created_at: 1000 },
  }
  rt.emitSatori({ ...event, login: { platform: 'telegram' } })
  rt.emitSatori({ ...event, login: { user: { id: '7' } } })
  rt.emitSatori(event)
  await handle.dispose()
  rt.emitSatori(event)
  assert.equal(received.length, 1)
  const { session } = received[0]
  assert.equal(session.type, 'private')
  assert.equal(session.channelId, 'dm-3')
  assert.equal(session.target.id, '3')
  assert.equal(session.author.isBot, true)
  assert.equal(session.sn, 21)
  assert.equal(session.timestamp, 1000)
  assert.equal(session.elements[1].type, 'image')
  assert.equal(session.event.message.content, event.message.content)
})

test('旧适配器文本不按标签执行，频道路由和平台回复 ID 在转换后保持不变', async t => {
  const { rt, received, handle } = await connect(t)
  rt.emitMessage({ type: 'channel', channelId: 'c', userId: 'u', content: '<at id="9"/>', replyTo: 'parent' })
  const { event, session } = received[0]
  assert.equal(session.type, 'channel')
  assert.equal(session.replyTo, 'parent')
  assert.equal(session.elements[0].type, 'text')
  assert.equal(event.message.content, '&lt;at id="9"/&gt;')
  assert.equal(event.message.id, undefined)
  const sent = []
  const send = createSendEvents(async () => false, (_, data) => sent.push(data.event))
  await send(handle.bot, 'channel', 'c', [{ type: 'image', attrs: { url: 'a' } }], async () => ({ id: 'r' }))
  assert.equal(sent[0].login.sn, event.login.sn)
  assert.equal(sent[0].user.id, '9')
  assert.equal(sent[0].message.id, 'r')
  assert.equal(sent[0].message.content, '<img src="a"/>')
  assert.equal(received.length, 1)
})
