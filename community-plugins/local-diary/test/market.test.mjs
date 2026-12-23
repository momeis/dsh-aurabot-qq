import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { tempV2Dir } from '../../../test/helpers/v2-data.js'
import { createHttp } from '../../../packages/app/http.ts'
import { packageDiary } from '../package-release.mjs'
import { createModules } from '../../../src/core/module/index.ts'
import { createCommunity, LOCAL_REGISTRY, localMarketDir } from '../../../src/core/module/market/community.ts'
import { readZip } from '../../../src/core/module/market/zip.ts'
import host from '../../../package.json' with { type: 'json' }

const id = 'momeis/local-diary'
const prefix = '/aurabot/api'
const ext = prefix + '/ext/' + id
const target = { platform: 'qq', botId: '1001', type: 'private', id: '2001' }
const log = { info() {}, debug() {}, warn() {}, error() {} }
const output = (file) => new URL('../dist/' + file, import.meta.url)

test('ZIP 通过本机市场安装、加载并运行独立面板与后端', async (t) => {
  const release = await packageDiary()
  const zip = await readFile(output(release.file))
  assert.equal(zip.length, release.artifact.size)
  assert.equal(createHash('sha256').update(zip).digest('hex'), release.artifact.sha256)
  assert.deepEqual([...readZip(zip).keys()].sort(), ['LICENSE', 'README.md', 'dist/panel.js', 'lib/index.js', 'package.json'])
  const root = tempV2Dir(join(tmpdir(), 'aurabot-community-local-diary-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  let config = { modules: {}, ext: {}, owners: [], enabled: true, safeMode: false }
  const state = { getConfig: () => config, setConfig: (value) => { config = value }, version: host.version }
  const reads = [], thoughts = []
  let dispatch
  const http = createHttp({ ...state, log, prefix, getMods: () => mods, ctx: {
    effect: (effect) => effect(), webServer: { register: ({ handler }) => { dispatch = handler } },
  } })
  const mods = createModules({
    ...state, ctx: {}, logger: { child: () => log }, builtins: [],
    core: {
      http: { body: http.readBody, raw: http.readRaw, query: http.query, send: http.send },
      hub: { async runSystemTurn(_id, _title, prompt, options) {
        thoughts.push({ prompt, options })
        return '今天过得不错。\n愿望：明天散步'
      } },
    },
    chatLog: { async read(room, day) {
      reads.push({ room, day })
      const row = (text, extras = {}) => ({ t: 1_700_000_000_000, who: 'user', target: room, text, ...extras })
      return [row('保留摘录'), row('忘记我', { forgottenAt: 1 }), row('其他账号', { target: { ...room, botId: '9001' } })]
    } },
  })
  t.after(async () => {
    await mods.shutdown()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
  })
  await cp(output('local-market/'), localMarketDir(), { recursive: true })
  const market = createCommunity({ ...state, mods, log, registryUrl: LOCAL_REGISTRY,
    fetcher: () => assert.fail('本机市场不应访问网络') })
  const listed = (await market.list({ force: true })).list.find((entry) => entry.id === id)
  assert.equal(listed?.version, release.version)
  const installed = await market.install(id)
  assert.equal(installed.ok, true, installed.message)
  assert.equal(config.modules[id].enabled, false)
  assert.equal(market.source(id).sha256, release.artifact.sha256)
  assert.equal(mods.hasRoute(ext + '/status'), false)

  const request = async (path, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = body === undefined ? 'GET' : 'POST'
    req.url = ext + path
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    assert.equal(mods.routeAccess(ext + path, req.method), 'panel', path)
    let response
    const res = { setHeader() {}, writeHead() {}, end(text) { response = JSON.parse(text) } }
    await dispatch(req, res)
    assert.ok(response, `${path} did not write a response`)
    return response
  }

  state.setConfig({ ...config,
    modules: { ...config.modules, [id]: { ...config.modules[id], enabled: true } },
    ext: { ...config.ext, [id]: { platform: target.platform, botId: target.botId, ownerId: target.id, on: false } },
  })
  await mods.sync()
  const status = mods.status().find((row) => row.id === id)
  assert.equal(status?.running, 'user', status?.error)
  assert.equal(status.panel, true)
  assert.match((await request('/status')).warning, /不是此机器人的 AuraBot 主人/)
  assert.equal((await request('/run', {})).ok, false)
  assert.equal(reads.length, 0, '未授权不读取聊天')

  state.setConfig({ ...config, owners: [{ platform: target.platform, botId: target.botId, userId: target.id, role: 5 }] })
  const run = await request('/run', { day: '2026-12-22' })
  assert.equal(run.ok, true, run.message)
  assert.deepEqual(reads, [{ room: target, day: '2026-12-22' }])
  assert.match(thoughts[0].prompt, /保留摘录/)
  assert.doesNotMatch(thoughts[0].prompt, /忘记我|其他账号/)
  assert.equal(thoughts[0].options.noTools, true)
  assert.deepEqual(thoughts[0].options.roomTarget, target)
  const verified = await request('/status')
  assert.equal(verified.items.length, 1)
  assert.equal(verified.items[0].file, run.file)
  assert.equal((await request('/read', { file: run.file })).body, '今天过得不错。\n愿望：明天散步')
  assert.equal((await request('/read', { file: '../' + run.file })).ok, false)
  const other = join(root, 'not-a-diary.md')
  await writeFile(other, '不可见')
  await symlink(other, join(verified.folder, '2026-12-21.md'), 'file')
    .catch((error) => { if (error.code !== 'EPERM') throw error })
  assert.equal((await request('/rescan', {})).ok, true)
  assert.equal((await request('/status')).items.length, 1)

  const source = mods.panelSource(id)
  assert.equal(source, await readFile(output('panel.js'), 'utf8'))
  const calls = []
  let reply
  const loaded = new Promise((resolve) => { reply = resolve })
  const React = { createElement: (...args) => args, useState: (v) => [v, () => {}], useMemo: (fn) => fn(), useEffect: (fn) => fn() }
  const Panel = new Function('React', 'h', 'ui', 'call', source)(React, null, {}, async (path, body) => {
    const result = await request(path, body)
    calls.push([path, result])
    if (path === '/read') reply(result)
    return result
  })
  assert.equal(typeof Panel, 'function')
  assert.ok(Panel({ running: true }))
  assert.equal((await loaded).body, '今天过得不错。\n愿望：明天散步')
  assert.deepEqual(calls.map(([path]) => path), ['/status', '/read'])
  assert.match(mods.contextFor({ target }), /今天过得不错/)
  assert.equal(mods.contextFor({ target: { ...target, id: '9001' } }), '')
  state.setConfig({ ...config, owners: [] })
  assert.equal((await request('/read', { file: run.file })).ok, false)
  assert.equal(mods.contextFor({ target }), '')
})
