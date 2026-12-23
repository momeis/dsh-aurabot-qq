import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('非主人群聊看到插件发送的视频回执，能用其 ID 引用并按候选 ID 发送表情', async (t) => {
  const prev = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aurabot-sent-'))
  process.env.AURABOT_DATA_DIR = root
  let id, videoId, input, hints
  const fake = createFakeDsh({
    brain: async ({ text, ctxText, inputText }) => {
      input = text
      hints = text + ctxText
      const tag = '<sticker id="' + id + '"/>'
      return inputText.includes('只发表情')
        ? '<message>' + tag + '</message>'
        : '<message><quote id="' + videoId + '"/>看到了' + tag + '</message>'
    },
  })
  t.after(() => {
    fake.dispose()
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
  })
  const channelId = 'sandbox-1'
  const plugin = join(root, 'modules', 'video-probe')
  mkdirSync(plugin, { recursive: true })
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({
    name: 'video-probe', type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(plugin, 'index.mjs'), `
    import { h } from 'aurabot'
    export function apply(ctx) {
      ctx.middleware((session, next) => session.content === 'BV1234567890'
        ? session.send([h.video('data:video/mp4;base64,AAAAAGZ0eXBpc29t')])
        : next())
    }
  `)
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    modules: { 'video-probe': { enabled: true } },
    enabled: true, owners: [{ platform: 'sandbox', userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'sandbox', id: channelId }] },
    chat: { maxInputWaitSec: 1, seedHistory: false },
    stickers: { enabled: true, limitTagged: false, autoChance: 0 },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function until(read) {
    for (let i = 0; i < 180; i++) {
      const value = await read()
      if (value) return value
      await delay(100)
    }
    assert.fail(JSON.stringify({ input, logs: fake.logs.slice(-6) }).slice(-1350))
  }
  const endpoint = await until(async () => {
    const status = (await fake.call('/sandbox/status')).json()
    return status.connected && status.url
  })
  const bot = app.bots.get('sandbox-bot', 'sandbox')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfcAAAAASUVORK5CYII=', 'base64')
  const added = await app.stickers.of(bot).addFromBuffer(png, { name: '米雪儿', upload: false })
  id = added.item.md5
  const state = async () => (await fetch(endpoint + '/_sandbox/state')).json()
  const outgoing = async () => (await state()).messages.filter(m => m.direction === 'out')
  const send = async (text, mention = true) => {
    const res = await fetch(endpoint + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId, userId: '10002',
        text: mention ? '@' + (await state()).self.name + ' ' + text : text }),
    })
    assert.ok(res.ok)
  }
  const images = async () => (await outgoing()).filter(m => /<(img|image)\b/.test(m.content))
  await send('BV1234567890', false)
  videoId = await until(async () => (await outgoing()).find(m => m.content.includes('<video'))?.id)
  assert.equal((await fake.call('/panel/messages')).status, 403)
  fake.ctx.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) })
  const feed = (await fake.call('/panel/messages')).json()
  assert.equal(feed.ok, true)
  assert.deepEqual(feed.rows, [], '沙盒收发只在自己的聊天室展示')
  assert.deepEqual((await fake.call('/panel/messages?epoch=' + feed.epoch + '&after=' + feed.seq)).json().rows, [])
  assert.equal(fake.turns.length, 0)
  await send('看看视频，发一张米雪儿')
  await until(async () => (await images()).length === 1)
  assert.ok(hints.includes(id) && hints.includes('米雪儿'))
  assert.ok(input.includes(videoId) && input.includes('[视频]'), input.slice(-1200))
  assert.doesNotMatch(input, /AAAAAGZ0/)
  assert.ok((await outgoing()).some(m => m.content.includes(videoId) && m.content.includes('看到了')))
  await send('只发表情')
  await until(async () => (await images()).length === 2)
  assert.ok(!(await outgoing()).some(m => m.content.includes('<sticker')))
})
