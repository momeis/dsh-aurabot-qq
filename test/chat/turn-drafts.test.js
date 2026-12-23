import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTurnEvents } from '../../packages/modules/chat/turn/events.ts'

function setup(chat = {}, overrides = {}) {
  const sent = [],
    rewrites = []
  const noop = () => {}
  const session = { id: 'sample' }
  const { onSessionEvent } = createTurnEvents({
    isDisposed: () => false,
    sessionToChat: new Map([['sample', 'private:1#qq/adapter-onebot']]),
    store: { sessionPersona: new Map(), pnow: () => ({ id: 'test' }) },
    turnState: new Map(),
    getConfig: () => ({ chat }),
    log: { info: noop, debug: noop, warn: noop },
    turnGuard: { markRunning: noop, clearRunning: noop },
    slowNoticeSent: new Set(),
    clearSlowNotices: noop,
    stopTyping: noop,
    release: noop,
    sendChain: new Map(),
    chainSend: (_, send) => send(),
    deliver: async (_, text) => {
      sent.push(text)
      return { sent: text }
    },
    ...overrides,
    mounted: new Map([['sample', { agent: { followup: async (msg) => rewrites.push(msg) } }]]),
  })
  return {
    sent,
    rewrites,
    step: (turn, content, step = 1) =>
      onSessionEvent(session, {
        type: 'assistant/message',
        data: { turn, step, message: { content } },
      }),
    end: (turn) =>
      onSessionEvent(session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } }),
  }
}
const reasoning = { type: 'reasoning', text: '定稿：<message>绝不发送</message>' }
const text = (text) => ({ type: 'text', text })
const call = { type: 'tool-call', id: 'a', name: 'browser_open' }
test('只有思考最多重写一次，旧开关不能把思考转成正文', () => {
  const s = setup({ rescueFromThinking: true })
  for (const n of [1, 2]) {
    s.step(n, [reasoning])
    s.end(n)
  }
  assert.equal(s.rewrites.length, 1)
  assert.ok(!JSON.stringify(s.rewrites).includes('绝不发送'))
  assert.deepEqual(s.sent, [])
})
test('只有思考后重写成功，只发新正文', () => {
  const s = setup()
  s.step(1, [reasoning])
  s.end(1)
  s.step(2, [text('<message>正式回复</message>')])
  s.end(2)
  assert.deepEqual(s.sent, ['<message>正式回复</message>'])
})
test('合法工具前言和最终的三条重复均保留，混入旁白的工具步不发', () => {
  const s = setup()
  const visible = '<message>我去查一下</message>'
  const triple = '<message>今天如果是疯狂星期四就好了</message>'.repeat(3)
  s.step(1, [reasoning, text(visible), call])
  s.step(1, [text('考虑回复' + visible.repeat(2)), call], 2)
  s.step(1, [text(triple)], 3)
  s.end(1)
  assert.deepEqual(s.sent, [visible, triple])
})
test('混杂候选草稿仅使用最后定稿段，明确沉默和工具后无正文不重试', () => {
  const s = setup()
  const final = '<message>没缓过来呢</message>'
  s.step(1, [text('候选<message>草稿</message>一条即可。' + final.repeat(2))])
  s.end(1)
  s.step(2, [reasoning, text('/')])
  s.end(2)
  s.step(3, [reasoning, call])
  s.step(3, [reasoning], 2)
  s.end(3)
  assert.deepEqual(s.sent, [final])
  assert.equal(s.rewrites.length, 0)
})

test('同一轮只去掉相邻的重复文本，保留不同数值、引用和下一轮相同回复', () => {
  const s = setup()
  const one = '<message>还有 10 分钟</message>'
  const two = '<message>还有 11 分钟</message>'
  const quote = '<message><quote id="1"/>好</message>'
  s.step(1, [text(one + '<message><text>还有 10 分钟</text></message>' + two + quote + quote)])
  s.end(1)
  s.step(2, [text(one + one)])
  s.end(2)
  assert.deepEqual(s.sent, [one + two + quote + quote, one])
})

test('只有裸文本时要求重写一次，重写后的完整消息块正常发送', () => {
  const s = setup()
  s.step(1, [reasoning, text('普通文字，没有包在消息块里')])
  s.end(1)
  assert.equal(s.rewrites.length, 1)
  assert.ok(JSON.stringify(s.rewrites).includes('<message>正文</message>'))
  assert.ok(JSON.stringify(s.rewrites).includes('包裹'))
  assert.deepEqual(s.sent, [])
  s.step(2, [text('<message>带标签的话</message>')])
  s.end(2)
  assert.deepEqual(s.sent, ['<message>带标签的话</message>'])
})

test('重写后仍只有裸文本时不发送，下一轮重新获得重写机会', () => {
  const s = setup()
  s.step(1, [text('普通文字')])
  s.end(1)
  s.step(2, [text('还是普通文字')])
  s.end(2)
  assert.equal(s.rewrites.length, 1)
  assert.deepEqual(s.sent, [])
  s.step(3, [text('第三轮普通文字')])
  s.end(3)
  assert.equal(s.rewrites.length, 2)
  assert.deepEqual(s.sent, [])
})

test('未闭合的消息块触发重写，明确沉默不触发', () => {
  const s = setup()
  s.step(1, [text('<message>半句')])
  s.end(1)
  assert.equal(s.rewrites.length, 1)
  s.step(2, [text('/')])
  s.end(2)
  s.step(3, [text('[沉默]')])
  s.end(3)
  assert.equal(s.rewrites.length, 1)
  assert.deepEqual(s.sent, [])
})

test('工具调用步的裸文本不触发重写，最终被工具步覆盖后也不触发', () => {
  const s = setup()
  s.step(1, [text('我先查一下'), call])
  s.end(1)
  assert.equal(s.rewrites.length, 0)
  s.step(2, [text('我先查一下')])
  s.step(2, [text('查到了'), call], 2)
  s.end(2)
  assert.equal(s.rewrites.length, 0)
  assert.deepEqual(s.sent, [])
})

test('无令牌的延迟结束回执使用原会话键和旧轮身份，不借用排队轮次的时间', async () => {
  const releases = []
  let source
  const room = 'private:1#qq/adapter-onebot'
  const sendChain = new Map([[room, Promise.resolve()]])
  const state = {
    lastTurn: -1, text: '', senders: new Set(['u']), archiveSelf: 'one',
    archivePersona: { id: 'fish' }, archiveContextAt: 15,
    pendingArchiveNamespace: 'other', pendingArchiveSelf: 'two',
    pendingArchivePersona: { id: 'bird' }, pendingArchiveContextAt: 88,
  }
  const s = setup({}, {
    turnState: new Map([['sample', state]]),
    release: (...args) => releases.push(args),
    sendChain,
    deliver: async (_, text, opts) => { source = opts.impressionSource; return { sent: text } },
  })
  s.step(1, [text('<message>第一轮</message>')])
  s.end(1)
  assert.equal(state.archiveContextAt, 88)
  await sendChain.get(room)
  assert.deepEqual(source, { selfId: 'one', persona: 'fish', speakers: ['u'], contextAt: 15 })
  assert.deepEqual(releases, [['private:1#qq/adapter-onebot', 'sample']])
})
