import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { SatoriClient } from '../../packages/adapters/satori/src/client.ts'
import { startServer } from '../../packages/modules/server-satori/server.ts'

const token = 'unit-test-access-token'
const log = { info() {}, warn() {}, debug() {}, error() {} }
const next = async socket => JSON.parse((await once(socket, 'message', { signal: AbortSignal.timeout(3000) }))[0])
const connect = async endpoint => {
  const socket = new WebSocket(endpoint.replace('http:', 'ws:') + '/events')
  await once(socket, 'open')
  return socket
}

test('Satori 鉴权、多账号、事件投影、断线续传与路由释放', async t => {
  const events = new Map()
  const sent = []
  const bots = ['a', 'b'].map(id => ({
    id, platform: 'qq', selfId: id, status: 'online', user: { id, raw: 'secret' },
    sendPrivateMessage: async (peer, elements) => {
      sent.push([id, peer, elements])
      return ['m1']
    },
  }))
  let routes
  const host = createServer((req, res) => routes.request(req, res))
  host.on('upgrade', (...args) => routes.upgrade(...args))
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  t.after(() => host.close())
  const ctx = {
    require: name => {
      assert.equal(name, 'sandbox-satori')
      return {
        endpoint: async () => 'http://127.0.0.1:' + host.address().port + '/satori/v1',
        mount(value) {
          assert.equal(routes, undefined)
          routes = value
          return () => { routes = undefined }
        },
      }
    },
    bots: { list: () => bots, get: id => bots.find(b => b.id === id) },
    on: (name, fn) => events.set(name, fn),
    setInterval: () => () => {},
  }
  await assert.rejects(startServer(ctx, { token: '' }), /令牌/)
  const { endpoint } = await startServer(ctx, { token, writable: true })
  t.after(() => events.get('dispose')())
  const bad = await connect(endpoint)
  bad.send(JSON.stringify({ op: 3, body: { token: 'wrong' } }))
  assert.equal((await once(bad, 'close'))[0], 4003)
  assert.equal((await fetch(endpoint + '/meta.get', { method: 'POST' })).status, 401)
  const socket = await connect(endpoint)
  socket.send(JSON.stringify({ op: 3, body: { token } }))
  const ready = await next(socket)
  assert.equal(ready.op, 4)
  assert.deepEqual(ready.body.logins.map(l => l.user.id), ['a', 'b'])
  assert.doesNotMatch(JSON.stringify(ready), /secret/)
  socket.send('{"op":1}')
  assert.deepEqual(await next(socket), { op: 2 })
  const bot = bots[1]
  events.get('message-created')({
    bot, userId: 'u', isPrivate: true, event: {
      channel: { id: 'c', type: 1 }, user: { id: 'u', raw: 'secret' },
      message: { id: 'first', content: '你好', elements: ['secret'] },
    },
  })
  const { body } = await next(socket)
  assert.equal(body.login.sn, ready.body.logins[1].sn)
  assert.doesNotMatch(JSON.stringify(body), /secret/)
  const client = new SatoriClient({ endpoint, token, log })
  t.after(() => client.close())
  client.bindLogin(ready.body.logins[1])
  const result = await client.call('message.create', { channel_id: body.channel.id, content: 'ok &amp; hi' })
  assert.deepEqual(result, [{ id: 'm1' }])
  assert.deepEqual(sent[0].slice(0, 2), ['b', 'u'])
  assert.equal(sent[0][2][0].attrs.content, 'ok & hi')
  await assert.rejects(client.call('message.create', { channel_id: body.channel.id, content: '<file src="file:///private"/>' }), /400/)
  socket.close()
  await once(socket, 'close')
  events.get('login-updated')({ bot })
  events.get('message-deleted')({ bot, data: { channel: { id: 'g' }, message: { id: 'del' } } })
  const resumed = await connect(endpoint)
  const received = []
  resumed.on('message', data => received.push(JSON.parse(data)))
  resumed.send(JSON.stringify({ op: 3, body: { token, sn: body.sn } }))
  resumed.send('{"op":1}')
  for (let i = 0; i < 100 && received.length < 3; i++) await delay(10)
  assert.deepEqual(received.map(r => r.op), [4, 0, 2])
  assert.equal(received[1].body.type, 'message-deleted')
  assert.ok(received[1].body.sn > body.sn)
  await events.get('dispose')()
  await startServer(ctx, { token })
  await assert.rejects(client.call('message.create', { channel_id: 'x', content: 'no' }), /403/)
  assert.equal(sent.length, 1)
})

test('内置 Satori 服务端与沙盒双向收发，遵守频道范围', { timeout: 30000 }, async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'satori-gateway-'))
  process.env.AURABOT_DATA_DIR = root
  const fake = createFakeDsh({ brain: async () => '/' })
  const rows = []
  let client
  t.after(() => {
    client?.close()
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, owners: [{ platform: 'sandbox', userId: '10001' }],
    adapterRanges: { 'adapter-sandbox': { mode: 'allow', channels: ['sandbox-1'], private: true } },
    inboundAccess: { groups: [{ platform: 'sandbox', id: 'sandbox-1' }] },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const until = async read => {
    for (let i = 0; i < 120; i++) {
      const v = await read()
      if (v) return v
      await delay(50)
    }
    assert.fail(JSON.stringify({ rows, logs: fake.logs.slice(-12) }).slice(-1400))
  }
  const endpoint = await until(async () => {
    const status = (await fake.call('/sandbox/status')).json()
    return status.connected && status.url
  })
  const url = endpoint + '/satori/v1'
  const meta = () => fetch(url + '/meta.get', { method: 'POST' })
  assert.equal((await meta()).status, 404)
  client = new SatoriClient({ endpoint: url, token, log, onEvent: e => rows.push(e) })
  const patch = {
    modules: { 'server-satori': { enabled: true } },
    ext: { 'server-satori': { token, writable: true, outgoing: true } },
  }
  assert.equal(app.getConfig().modules['server-satori'].enabled, false)
  const denied = (await fake.call('/save', patch)).json()
  assert.equal(denied.ok, false)
  assert.match(denied.message, /主人/)
  let owner = true
  fake.ctx.provide('connection', { admit: () => ({ peer: { principal: { kind: owner ? 'owner' : 'guest' } } }) })
  const saved = (await fake.call('/save', patch)).json()
  assert.ok(saved.ok, saved.message)
  await until(async () => (await meta()).status === 401)
  const reveal = () => fake.call('/panel/secret', { module: 'server-satori', key: 'token' }, { 'x-aurabot-reveal': '1' })
  assert.equal((await reveal()).json().value, token)
  owner = false
  assert.equal((await reveal()).status, 403)
  assert.ok(!JSON.stringify((await fake.call('/panel/config')).json()).includes(token))
  assert.equal((await fake.call('/save', { ext: { 'server-satori': { token: 'unauthorized-update' } } })).json().ok, false)
  owner = true
  const logins = await client.connect().catch(err => assert.fail(err.message + JSON.stringify(fake.logs.slice(-15))))
  const login = logins.find(l => l.platform === 'sandbox')
  assert.ok(login?.user?.id)
  client.bindLogin(login)
  for (const channelId of ['forbidden', 'sandbox-1']) {
    const result = await fetch(endpoint + '/_sandbox/send', { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId, userId: '10002', text: '收到 ' + channelId }) })
    assert.ok(result.ok)
  }
  const event = await until(() => rows.find(e => e.message?.content.includes('收到 sandbox-1')))
  assert.equal(event.type, 'message-created')
  assert.equal(event.login.user.id, login.user.id)
  await assert.rejects(client.call('message.create', { channel_id: 'forbidden', content: '禁止外发' }), /403/)
  const result = await client.call('message.create', { channel_id: event.channel.id, content: '回复测试' })
  assert.ok(result[0]?.id)
  await until(() => rows.find(e => e.message?.id === result[0].id))
  const state = await (await fetch(endpoint + '/_sandbox/state')).json()
  assert.ok(state.messages.some(m => m.direction === 'out' && m.content.includes('回复测试')))
  assert.ok(!rows.some(e => e.channel?.id === 'forbidden'))
  const stopped = (await fake.call('/save', { modules: { 'server-satori': { enabled: false } } })).json()
  assert.ok(stopped.ok, stopped.message)
  await until(async () => (await meta()).status === 404)
  assert.equal((await (await fetch(endpoint + '/_sandbox/state')).json()).url, endpoint)
})

test('保存启用的服务在冷启动后仍与沙盒共用端口', { timeout: 30000 }, async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'satori-startup-'))
  process.env.AURABOT_DATA_DIR = root
  const fake = createFakeDsh({ brain: async () => '/' })
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, modules: { 'server-satori': { enabled: true } },
    ext: { 'server-satori': { token } },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  for (let i = 0; i < 100; i++) {
    const page = (await fake.call('/panel/bootstrap')).json().pages?.find(p => p.moduleId === 'adapter-sandbox')
    if (page?.url) {
      const result = await fetch(new URL('/satori/v1/meta.get', page.url), {
        method: 'POST', headers: { authorization: 'Bearer ' + token },
      })
      if (result.ok && (await result.json()).logins.some(l => l.platform === 'sandbox')) return
    }
    await delay(50)
  }
  assert.fail(JSON.stringify(fake.logs.filter(line => JSON.stringify(line).includes('satori')).slice(-5)))
})
