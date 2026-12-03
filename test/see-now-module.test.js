import test from 'node:test'
import assert from 'node:assert/strict'
import seeNow from '../src/modules/see-now/index.js'

const OWNER = '10001'

function setup({ enabled = false, allOwner = true, imageToolBlock = async () => ({ type: 'image', attachment: { attachmentId: 'shot' } }), listCameraDevices = async () => ({ ok: true, platform: 'win32', devices: [] }), timers } = {}) {
  const settings = { enabled, fps: 2, quality: 'low' }
  const commands = new Map()
  const routes = new Map()
  const received = []
  const configListeners = []
  const sessions = { [`private:${OWNER}`]: { sessionId: 'owner-session-1' } }
  let toolBuilder
  let dispose
  let savedPatch = null
  const hub = {
    sessions: () => sessions,
    turnSendersAllOwner: () => allOwner,
    remountAll() {},
    receiveOwnerMessage: async (...args) => { received.push(args); return { ok: true } },
  }
  const config = { ownerQQ: OWNER, enabled: true, safeMode: false, bili: {} }
  const capture = {
    start: async () => ({ ok: true, state: { warning: null } }),
    stop: async () => { capture.stopCalls = (capture.stopCalls || 0) + 1; return { ok: true, stopped: true } },
    dispose: async () => {},
    peek: () => ({ ok: true, image: Buffer.from('png'), frames: 2, message: '截图' }),
    state: () => ({ supported: true, running: false, starting: false, frames: 0, pending: 0, since: 0 }),
    configure() {},
    takePending: () => null,
    restorePending: (sheet) => { capture.restoredSheet = sheet; return true },
  }
  const api = {
    config: () => config,
    settings: () => settings,
    isOwner: (id) => String(id) === OWNER,
    core: { hub, mutes: { muted: () => false }, http: { body: async (req) => req.body, send: () => {} } },
    dsh: {},
    log: { info() {}, warn() {}, debug() {}, error() {} },
    command: (spec) => commands.set(spec.name, spec),
    route: (path, handler, options) => routes.set(path, { handler, options }),
    tool: (builder) => { toolBuilder = builder },
    on: (event, fn) => { if (event === 'config') configListeners.push(fn) },
    onDispose: (fn) => { dispose = fn },
    saveSettings: (patch) => { savedPatch = patch; Object.assign(settings, patch); return settings },
    rule() {},
  }
  const exports = seeNow.setup(api, {
    findFfmpeg: (configured) => configured || 'ffmpeg.exe',
    imageToolBlock,
    listCameraDevices,
    createSeeNowCapture: () => capture,
    ...(timers ? { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout } : {}),
  })
  return {
    settings, commands, routes, hub, sessions, exports, received, config, capture, configListeners, api, get savedPatch() { return savedPatch }, dispose: () => dispose?.(),
    build: (kind, chatId, userId) => {
      const tools = toolBuilder({ chat: { kind, chatId, userId }, sessionId: 's1' })
      return tools == null ? [] : Array.isArray(tools) ? tools : [tools]
    },
  }
}

function fakeTimers() {
  let nextId = 0
  const pending = new Map()
  return {
    pending,
    setTimeout(fn, ms) {
      const timer = { id: ++nextId, fn, ms, unref() {} }
      pending.set(timer.id, timer)
      return timer
    },
    clearTimeout(timer) { pending.delete(timer.id) },
    async fire(timer) {
      pending.delete(timer.id)
      await timer.fn()
    },
  }
}

test('see-now is registered with disabled permission and hides the tool from other chats', () => {
  assert.equal(seeNow.defaults.enabled, false)
  const s = setup()
  assert.deepEqual(s.build('private', `private:${OWNER}`, OWNER), [])

  s.settings.enabled = true
  assert.deepEqual(s.build('group', 'group:20002', OWNER), [])
  assert.deepEqual(s.build('private', 'private:20002', '20002'), [])
  assert.equal(s.build('private', `private:${OWNER}`, OWNER)[0].name, 'see_now')
})

test('see-now tool rechecks that every sender in the current turn is the owner', async () => {
  const s = setup({ enabled: true, allOwner: false })
  const tool = s.build('private', `private:${OWNER}`, OWNER)[0]
  const result = await tool.execute({ action: 'status' })
  assert.equal(result.ok, false)
  assert.match(result.message, /本轮所有发言者都必须是主人/)
})

test('see-now command rejects groups and non-owner private chats', async () => {
  const s = setup()
  const run = s.commands.get('seenow').run
  assert.match(await run('status', { kind: 'group', chatId: 'group:20002', userId: OWNER }), /只能由主人在私聊中使用/)
  assert.match(await run('status', { kind: 'private', chatId: 'private:20002', userId: '20002' }), /只能由主人在私聊中使用/)
  assert.match(await run('status', { kind: 'private', chatId: `private:${OWNER}`, userId: OWNER }), /许可：关闭/)
})

test('see-now command rejects simulated commands and hands screenshots to the existing owner session', async () => {
  const s = setup({ enabled: true })
  const run = s.commands.get('seenow').run
  assert.match(await run('start', { raw: { simulated: true } }), /模拟命令/)
  assert.equal(await run('peek', { kind: 'private', chatId: `private:${OWNER}`, userId: OWNER }), '')
  assert.equal(s.received.length, 1)
  assert.equal(s.received[0][0], `private:${OWNER}`)
  assert.equal(s.received[0][1].via, 'see-now')
  assert.equal(typeof s.received[0][1].assertAuthorized, 'function')
})

test('see_now returns an attachment to the model and denies it if owner changes during registration', async () => {
  const s = setup({ enabled: true })
  const tool = s.build('private', `private:${OWNER}`, OWNER)[0]
  const result = await tool.execute({ action: 'peek' })
  assert.equal(result.ok, true)
  assert.equal(result.image.attachment.attachmentId, 'shot')
  assert.deepEqual(tool.output.render({}, result).map((block) => block.type), ['text', 'image'])

  const changed = setup({ enabled: true, imageToolBlock: async () => {
    changed.config.ownerQQ = '20002'
    return { type: 'image', attachment: { attachmentId: 'stale' } }
  } })
  const staleTool = changed.build('private', `private:${OWNER}`, OWNER)[0]
  const rejected = await staleTool.execute({ action: 'peek' })
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /身份或屏幕读取许可已变化/)
})

test('module exposes status only to the panel and disposes the capture session', async () => {
  const s = setup({ enabled: true })
  assert.deepEqual(s.routes.get('/see-now/status').options, { access: 'panel' })
  const response = s.routes.get('/see-now/status').handler()
  assert.equal(response.ok, true)
  assert.equal(s.exports.capture, undefined, 'mutable capture controller is not exported to other modules')
  await s.dispose()
})

test('permission removal stops capture and changing configured ffmpeg updates the session', async () => {
  const s = setup({ enabled: true })
  let configured
  s.capture.configure = (options) => { configured = options }
  let stopped = 0
  s.capture.stop = async () => { stopped += 1; return { ok: true, stopped: true } }

  const before = { ...s.config, ext: { 'see-now': { enabled: true, fps: 2, quality: 'low' } } }
  const revoked = { ...s.config, ext: { 'see-now': { fps: 2, quality: 'low' } } }
  Object.assign(s.config, revoked)
  s.configListeners[0](revoked, before)
  assert.equal(stopped, 1)
  await Promise.resolve()

  const movedFfmpeg = { ...before, bili: { ffmpegPath: 'D:\\tools\\ffmpeg.exe' } }
  Object.assign(s.settings, { enabled: true, fps: 2, quality: 'low' })
  Object.assign(s.config, movedFfmpeg)
  s.configListeners[0](movedFfmpeg, before)
  assert.equal(configured.ffmpegPath, 'D:\\tools\\ffmpeg.exe')
  assert.equal(configured.ffmpegAvailable, true)
  assert.equal(configured.fps, 2)
  assert.equal(configured.quality, 'low')
})

test('watch action requires an existing, unmuted owner session', async () => {
  const s = setup({ enabled: true })
  delete s.sessions[`private:${OWNER}`]
  const result = await s.routes.get('/see-now/action').handler({ body: { action: 'watch' } })
  assert.equal(result.ok, false)
  assert.match(result.message, /会话不存在/)
  assert.equal(s.capture.startCalls || 0, 0)
})

test('watch cancels and stops capture if permission is revoked while startup awaits', async () => {
  const s = setup({ enabled: true })
  let finishStart
  let stopped = 0
  s.capture.start = () => new Promise((resolve) => { finishStart = resolve })
  s.capture.stop = async () => { stopped += 1; return { ok: true, stopped: true } }
  const pending = s.routes.get('/see-now/action').handler({ body: { action: 'watch' } })
  await Promise.resolve()
  s.settings.enabled = false
  finishStart({ ok: true })
  const result = await pending
  assert.equal(result.ok, false)
  assert.match(result.message, /许可已变化/)
  assert.equal(stopped, 1)
  assert.equal(s.routes.get('/see-now/status').handler().watching, false)
})

test('watch stops after the owner session is replaced during startup', async () => {
  const s = setup({ enabled: true })
  let finishStart
  let stopped = 0
  s.capture.start = () => new Promise((resolve) => { finishStart = resolve })
  s.capture.stop = async () => { stopped += 1; return { ok: true, stopped: true } }
  const pending = s.routes.get('/see-now/action').handler({ body: { action: 'watch' } })
  await Promise.resolve()
  s.sessions[`private:${OWNER}`] = { sessionId: 'owner-session-2' }
  finishStart({ ok: true })
  const result = await pending
  assert.equal(result.ok, false)
  assert.match(result.message, /会话或屏幕读取许可已变化/)
  assert.equal(stopped, 1)
})

test('camera device route returns local devices only when permission is active', async () => {
  const s = setup({ enabled: true, listCameraDevices: async (options) => ({ ok: true, platform: options.platform, devices: [{ name: 'Camera', value: 'Camera' }] }) })
  const route = s.routes.get('/see-now/devices')
  assert.deepEqual(route.options, { access: 'panel' })
  assert.deepEqual(await route.handler(), { ok: true, platform: process.platform, devices: [{ name: 'Camera', value: 'Camera' }] })
  s.settings.enabled = false
  assert.equal((await route.handler()).ok, false)
})

test('panel configure rejects a stale request after screen permission is revoked', async () => {
  const s = setup({ enabled: true })
  let releaseBody
  s.api.core.http.body = async (req) => { await new Promise((resolve) => { releaseBody = resolve }); return req.body }
  const route = s.routes.get('/see-now/action')
  const pending = route.handler({ body: { action: 'configure', fps: 9 } })
  await Promise.resolve()
  s.settings.enabled = false
  releaseBody()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(s.savedPatch, null)
})

test('watch restores a sheet after temporary delivery failure and retries on the next interval', async () => {
  const timers = fakeTimers()
  const s = setup({ enabled: true, timers })
  const sheet = { image: Buffer.from('png'), frames: 2 }
  let pending = true
  s.capture.state = () => ({ running: true, supported: true, frames: 2, pending: 1, since: 1 })
  s.capture.takePending = () => pending ? (pending = false, sheet) : null
  s.capture.restorePending = (restored) => { s.capture.restoredSheet = restored; pending = true; return true }
  let deliveries = 0
  s.hub.receiveOwnerMessage = async () => {
    deliveries += 1
    if (deliveries === 1) throw new Error('temporary model failure')
  }

  const started = await s.routes.get('/see-now/action').handler({ body: { action: 'watch' } })
  assert.equal(started.ok, true)
  const first = [...timers.pending.values()][0]
  await timers.fire(first)
  assert.equal(s.capture.restoredSheet, sheet)
  assert.equal(timers.pending.size, 1)

  const second = [...timers.pending.values()][0]
  await timers.fire(second)
  assert.equal(deliveries, 2)
  assert.equal(s.routes.get('/see-now/status').handler().watching, true)
})

test('a cancelled observation timer cannot deliver after pause', async () => {
  const timers = fakeTimers()
  const s = setup({ enabled: true, timers })
  let taken = 0
  s.capture.state = () => ({ running: true, supported: true, frames: 1, pending: 1, since: 1 })
  s.capture.takePending = () => { taken += 1; return { image: Buffer.from('png'), frames: 1 } }
  await s.routes.get('/see-now/action').handler({ body: { action: 'watch' } })
  const staleTimer = [...timers.pending.values()][0]
  await s.routes.get('/see-now/action').handler({ body: { action: 'unwatch' } })
  await timers.fire(staleTimer)
  assert.equal(taken, 0)
  assert.equal(s.received.length, 0)
  assert.equal(timers.pending.size, 0)
})

test('an older concurrent watch start cannot cancel the newer watch', async () => {
  const timers = fakeTimers()
  const s = setup({ enabled: true, timers })
  let finishStart
  let stopCalls = 0
  let startPromise
  s.capture.start = () => startPromise ||= new Promise((resolve) => {
    finishStart = () => {
      s.capture.isRunning = true
      resolve({ ok: true })
    }
  })
  s.capture.stop = async () => { stopCalls += 1; s.capture.isRunning = false; return { ok: true, stopped: true } }
  s.capture.state = () => ({ running: s.capture.isRunning === true, supported: true, frames: 0, pending: 0, since: 0 })
  const route = s.routes.get('/see-now/action')
  const older = route.handler({ body: { action: 'watch' } })
  await Promise.resolve()
  const newer = route.handler({ body: { action: 'watch' } })
  await Promise.resolve()
  await Promise.resolve()
  finishStart()
  const results = await Promise.all([older, newer])

  assert.equal(results[0].ok, false)
  assert.equal(results[1].ok, true)
  assert.equal(s.routes.get('/see-now/status').handler().watching, true)
  assert.equal(stopCalls, 0)
  assert.equal(timers.pending.size, 1)
})
