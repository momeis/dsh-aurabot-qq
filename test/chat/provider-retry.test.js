import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTurnEvents } from '../../packages/modules/chat/turn/events.ts'
import { transientProviderError } from '../../packages/modules/chat/turn/provider-retry.ts'

const unavailable = {
  kind: 'error',
  error: { name: 'LlmError', message: 'server_error: Service is temporarily unavailable. Please retry later.' },
}

function setup({ followup } = {}) {
  const sent = []
  const rewrites = []
  const releases = []
  const failures = []
  const logs = []
  const noop = () => {}
  const session = { id: 'sample' }
  const chatId = 'private:1#qq/adapter-onebot'
  const agent = {
    followup: followup
      ? (msg) => followup(msg, rewrites)
      : async (msg) => {
          rewrites.push(msg)
        },
  }
  const { onSessionEvent } = createTurnEvents({
    isDisposed: () => false,
    sessionToChat: new Map([['sample', chatId]]),
    store: { sessionPersona: new Map(), pnow: () => ({ id: 'test' }) },
    turnState: new Map(),
    getConfig: () => ({ chat: {} }),
    log: {
      info: (...args) => logs.push(args.join(' ')),
      debug: noop,
      warn: (...args) => logs.push(args.join(' ')),
    },
    turnGuard: { markRunning: noop, clearRunning: noop },
    slowNoticeSent: new Set(),
    clearSlowNotices: noop,
    stopTyping: noop,
    release: (id) => releases.push(id),
    notifyFailure: (id, reason) => failures.push([id, reason]),
    sendChain: new Map(),
    chainSend: (_, send) => send(),
    deliver: async (_, text) => {
      sent.push(text)
      return { sent: text }
    },
    mounted: new Map([['sample', { agent }]]),
  })
  return {
    sent,
    rewrites,
    releases,
    failures,
    logs,
    chatId,
    step: (turn, content, step = 1) =>
      onSessionEvent(session, { type: 'assistant/message', data: { turn, step, message: { content } } }),
    end: (turn, reason) =>
      onSessionEvent(session, { type: 'turn/end', data: { turn, reason: reason ?? { kind: 'completed' } } }),
  }
}
const text = (t) => ({ type: 'text', text: t })
const call = { type: 'tool-call', id: 'a', name: 'browser_open' }

test('只把上游临时故障判为可重试', () => {
  assert.equal(transientProviderError(unavailable), true)
  assert.equal(transientProviderError({ kind: 'failed', error: { message: 'HTTP 503 Service Unavailable' } }), true)
  assert.equal(transientProviderError({ kind: 'failed', error: { statusCode: 429, message: 'slow down' } }), true)
  assert.equal(transientProviderError({ kind: 'failed', error: { message: 'socket hang up' } }), true)
  assert.equal(transientProviderError({ kind: 'failed', error: { message: 'Request timed out' } }), true)
  assert.equal(transientProviderError({ kind: 'failed', error: { cause: { code: 'ECONNRESET', message: 'read ECONNRESET' } } }), true)
  assert.equal(transientProviderError({ kind: 'failed', error: { message: 'pi-ai detected context overflow for model "gpt-6.2-sol"' } }), false)
  assert.equal(transientProviderError({ kind: 'failed', error: { statusCode: 400, message: 'maximum context length exceeded' } }), false)
  assert.equal(transientProviderError({ kind: 'failed', error: { statusCode: 401, message: 'Unauthorized: invalid api key' } }), false)
  assert.equal(transientProviderError({ kind: 'failed', error: { message: 'insufficient quota' } }), false)
  assert.equal(transientProviderError({ kind: 'failed', error: { message: 'SensitiveContentDetected' } }), false)
  assert.equal(transientProviderError({ kind: 'aborted', error: { message: 'server_error: temporarily unavailable' } }), false)
  assert.equal(transientProviderError({ kind: 'completed' }), false)
  assert.equal(transientProviderError(undefined), false)
})

test('私聊遇到上游 503 自动重试一次，重试成功后正常发送', async () => {
  const s = setup()
  s.end(1, unavailable)
  assert.equal(s.rewrites.length, 1)
  assert.equal(s.rewrites[0].source.kind, 'aurabot')
  assert.equal(s.rewrites[0].source.speaker.role, 'system')
  assert.equal(s.rewrites[0].source.speaker.chat, 'private')
  assert.match(s.rewrites[0].content[0].text, /暂时不可用/)
  assert.deepEqual(s.failures, [])
  assert.deepEqual(s.releases, [])
  s.step(2, [text('<message>回来了</message>')])
  s.end(2)
  assert.deepEqual(s.sent, ['<message>回来了</message>'])
  assert.deepEqual(s.failures, [])
})

test('重试后仍失败只再走原失败路径，不无限重试，下一轮重新获得机会', () => {
  const s = setup()
  s.end(1, unavailable)
  s.end(2, unavailable)
  assert.equal(s.rewrites.length, 1)
  assert.equal(s.failures.length, 1)
  assert.deepEqual(s.releases, [s.chatId])
  assert.ok(s.logs.some((line) => line.includes('没正常结束')))
  s.end(3, unavailable)
  assert.equal(s.rewrites.length, 2)
  assert.equal(s.failures.length, 1)
})

test('已调用工具、被打断或非临时错误都不自动重试', () => {
  const withTools = setup()
  withTools.step(1, [call])
  withTools.end(1, unavailable)
  assert.equal(withTools.rewrites.length, 0)
  assert.equal(withTools.failures.length, 1)

  const aborted = setup()
  aborted.end(1, { kind: 'aborted', error: unavailable.error })
  assert.equal(aborted.rewrites.length, 0)

  const overflow = setup()
  overflow.end(1, { kind: 'failed', error: { message: 'pi-ai detected context overflow for model "gpt-6.2-sol"' } })
  assert.equal(overflow.rewrites.length, 0)
  assert.equal(overflow.failures.length, 1)
})

test('重试请求本身发不出去时释放回合，并允许下一轮再试', async () => {
  let reject = true
  const s = setup({
    followup: async (msg, rewrites) => {
      if (reject) throw new Error('agent disposed')
      rewrites.push(msg)
    },
  })
  s.end(1, unavailable)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(s.releases, [s.chatId])
  assert.ok(s.logs.some((line) => line.includes('重试请求失败')))
  reject = false
  s.end(2, unavailable)
  assert.equal(s.rewrites.length, 1)
  assert.deepEqual(s.failures, [])
})
