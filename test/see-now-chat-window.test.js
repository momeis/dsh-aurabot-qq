import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createSeeNowChatWindow } from '../src/modules/see-now/chat-window.js'

function fakeChild() {
  const child = new EventEmitter()
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.killed = false
  child.kill = () => { child.killed = true; return true }
  return child
}

function lines(stream) {
  let data = ''
  stream.on('data', (chunk) => { data += String(chunk) })
  return () => data.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
}

test('desktop chat window exchanges bounded JSON events and closes its child process', async () => {
  const child = fakeChild()
  const written = lines(child.stdin)
  const messages = []
  const errors = []
  let spawnedWith = null
  let closed = 0
  const window = createSeeNowChatWindow({
    pythonPath: 'python3',
    spawnFn: (python, args, options) => {
      spawnedWith = { python, args, options }
      return child
    },
    onMessage: async (text) => { messages.push(text) },
    onError: (message) => errors.push(message),
    onClose: () => { closed += 1 },
  })

  assert.equal(window.open().ok, true)
  assert.equal(spawnedWith.python, 'python3')
  assert.equal(spawnedWith.options.windowsHide, true)
  child.stdout.write('{"type":"message","text":"看一下"}\n')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(messages, ['看一下'])

  window.setBusy(true)
  window.reply('已看到')
  assert.deepEqual(written(), [
    { type: 'control', action: 'busy', value: true },
    { type: 'message', role: 'assistant', text: '已看到', at: written()[1].at },
  ])
  assert.equal(window.close().ok, true)
  child.emit('close', 0)
  assert.equal(window.state().open, false)
  assert.equal(closed, 1)
  assert.deepEqual(errors, [])
})

test('desktop chat window reports handler errors to the UI and supports Python reconfiguration', async () => {
  const child = fakeChild()
  const written = lines(child.stdin)
  const spawnCalls = []
  const window = createSeeNowChatWindow({
    pythonPath: 'python',
    spawnFn: (python) => { spawnCalls.push(python); return child },
    onMessage: async () => { throw new Error('会话已暂停') },
  })
  window.configure({ pythonPath: 'C:\\Python\\python.exe' })
  window.open()
  child.stdout.write('{"type":"message","text":"继续"}\n')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(spawnCalls, ['C:\\Python\\python.exe'])
  assert.deepEqual(written(), [
    { type: 'meta', text: '会话已暂停' },
    { type: 'control', action: 'busy', value: false },
  ])
  window.close()
  child.emit('close', 0)
})

test('desktop chat window forwards microphone request and status actions', async () => {
  const child = fakeChild()
  const actions = []
  const window = createSeeNowChatWindow({
    spawnFn: () => child,
    onAction: async (event) => actions.push(event),
  })
  window.open()
  child.stdout.write('{"type":"microphone_request","enabled":true}\n{"type":"microphone_status","text":"麦克风已连接"}\n')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(actions.map((event) => event.type), ['microphone_request', 'microphone_status'])
  window.close()
  child.emit('close', 0)
})

test('desktop chat window exposes a startup exit reason in its state', () => {
  const child = fakeChild()
  const errors = []
  const window = createSeeNowChatWindow({
    spawnFn: () => child,
    onError: (message) => errors.push(message),
  })
  window.open()
  child.emit('close', 2)
  assert.equal(window.state().error, '桌面聊天窗退出（2）。')
  assert.deepEqual(errors, ['桌面聊天窗退出（2）。'])
})
