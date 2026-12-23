import { isSandboxBot } from '../../src/core/config/owners.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { testDatabase } from '../helpers/database.js'
import { createSandboxServer } from '../../packages/adapters/sandbox/server.ts'
import { isLocalSandboxPage } from '../../client/core/ui/page-url.ts'

async function until(read) {
  for (let i = 0; i < 150; i++) {
    const value = await read()
    if (value) return value
    await delay(20)
  }
  assert.fail('等待沙盒或 Satori 实例超时')
}

test('宿主按实际注册区分沙盒与同号 Satori，隔离 Admin、名单、绑定主人和总开关', async (t) => {
  const sharedId = 'shared-login'
  const foreign = createSandboxServer({
    storage: await testDatabase(t),
    selfId: sharedId,
    token: 'fixture',
  })
  await foreign.start()
  t.after(() => foreign.close())
  const root = tempV2Dir(join(tmpdir(), 'aurabot-sandbox-identity-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const fake = createFakeDsh({ brain: async () => '' })
  t.after(() => {
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })

  const plugin = join(root, 'modules', 'foreign-satori')
  mkdirSync(plugin, { recursive: true })
  writeFileSync(
    join(plugin, 'package.json'),
    JSON.stringify({
      name: 'foreign-satori',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3, kind: 'adapter', platforms: ['sandbox'] },
    }),
  )
  const protocol = new URL('../../packages/adapters/satori/src/index.ts', import.meta.url)
  writeFileSync(
    join(plugin, 'index.mjs'),
    `
    import { satoriAdapter } from ${JSON.stringify(protocol.href)}
    export async function apply(ctx) {
      await ctx.adapter(satoriAdapter(), { endpoint: ${JSON.stringify(foreign.url)}, platform: 'sandbox', token: 'fixture' })
    }
  `,
  )
  const probe = join(root, 'modules', 'authority-probe')
  mkdirSync(probe, { recursive: true })
  writeFileSync(
    join(probe, 'package.json'),
    JSON.stringify({
      name: 'authority-probe',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(probe, 'index.mjs'),
    `
    export function apply(ctx) {
      ctx.command('rankprobe', session => session.send('rank ' + session.authority + ' via ' + session.bot.id))
    }
  `,
  )
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      modules: {
        'adapter-satori': { enabled: true },
        'foreign-satori': { enabled: true },
        'authority-probe': { enabled: true },
      },
      ext: {
        'adapter-sandbox': { selfId: sharedId },
        'adapter-satori': { platform: 'satori', endpoint: foreign.url, token: 'fixture' },
      },
      owners: [{ platform: 'sandbox', botId: 'foreign-satori', userId: 'remote-owner' }],
    }),
  )
  fake.ctx.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) })
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const call = async (path, body) => (await fake.call(path, body)).json()
  const local = await until(async () => {
    const state = await call('/sandbox/status')
    return state.connected && state
  })
  const localBot = app.bots.get(sharedId, 'sandbox')
  const externalBot = await until(() => app.bots.get('foreign-satori', 'sandbox'))
  const generic = await until(() => app.bots.get(sharedId, 'satori'))
  assert.equal(isSandboxBot(localBot), true)
  assert.ok(localBot.replyElements['sandbox:markdown'])
  for (const bot of [externalBot, generic]) {
    assert.equal(isSandboxBot(bot), false)
    assert.equal(bot.selfId, sharedId)
    assert.equal(bot.replyElements, undefined)
  }
  const boot = await call('/panel/bootstrap')
  assert.deepEqual(
    boot.connections
      .filter((row) => row.selfId === sharedId)
      .map((row) => row.instanceId)
      .sort(),
    ['adapter-sandbox', 'adapter-satori', 'foreign-satori'],
  )
  assert.equal(isLocalSandboxPage(boot.pages.find((page) => page.path === '/sandbox')), true)
  assert.equal(isLocalSandboxPage({ moduleId: 'foreign-satori', path: '/sandbox' }), false)
  const perms = app.modules.services.get('session-authority')
  const inbound = { type: 'group', userId: 'admin', channelId: 'sandbox-1' }
  const scope = (bot) => ({ platform: bot.platform, botId: bot.id })
  assert.equal(perms.accepts(scope(localBot), inbound), true)
  assert.equal(perms.read(scope(localBot), inbound), 5)
  for (const bot of [externalBot, generic]) {
    assert.equal(perms.accepts(scope(bot), inbound), false)
    assert.equal(perms.read(scope(bot), inbound), 1)
  }
  const pairing = (instance, bot) =>
    call('/panel/connect/owner', { instance, ...scope(bot), selfId: sharedId })
  assert.equal((await pairing('adapter-sandbox', localBot)).ok, false)
  assert.equal((await pairing('adapter-satori', generic)).ok, true)
  const gate = (await call('/panel/config')).config.inboundAccess
  assert.ok(
    (
      await call('/save', {
        inboundAccess: { ...gate, groups: [{ ...scope(externalBot), id: 'sandbox-1' }] },
      })
    ).ok,
  )
  const probeAt = async (endpoint, expected) => {
    const sent = await fetch(endpoint + '/_sandbox/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '/rankprobe', kind: 'group', userId: 'admin' }),
    })
    assert.ok(sent.ok)
    await until(async () =>
      (await (await fetch(endpoint + '/_sandbox/state')).json()).messages.some(
        (m) => m.direction === 'out' && m.content.includes(expected),
      ),
    )
  }
  await probeAt(foreign.url, 'rank 1 via foreign-satori')
  const preview = await call('/panel/messages')
  assert.ok(preview.rows.some(row => row.botId === externalBot.id))
  assert.ok((await call('/save', { enabled: false })).ok)
  const pulse = await call('/panel/pulse')
  assert.ok(pulse.connections.every((row) => !row.enabled && row.stage !== 'connected'))
  assert.equal(app.bots.list().length, 0)
  assert.equal((await call('/sandbox/status')).code, 'DISABLED')
  assert.ok((await call('/save', { enabled: true })).ok)
  const resumed = await until(async () => {
    const state = await call('/sandbox/status')
    return state.connected && state
  })
  await probeAt(resumed.url, 'rank 5 via ' + sharedId)
  const afterLocal = await call('/panel/messages')
  assert.ok(!afterLocal.rows.some(row => row.botId === localBot.id && row.platform === localBot.platform))
})
