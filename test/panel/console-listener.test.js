import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { consoleListener } from '../../packages/app/panel/system/listener.ts'
import { detectLanConsole } from '../../packages/app/panel/system/lan-console.ts'
import { networkInterfaces } from 'node:os'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { launcherNetwork } from '../../scripts/console-network.mjs'

test('旧登录地址只跳转到 DSH 控制台，加载与卸载都保留宿主首页', async (t) => {
  const host =
    Object.values(networkInterfaces())
      .flat()
      .find((ip) => ip?.family === 'IPv4' && !ip.internal)?.address || '127.0.0.1'
  const carrier = createServer((_, res) => res.end('Harness'))
  carrier.listen(0, host)
  await once(carrier, 'listening')
  t.after(
    () =>
      new Promise((resolve) => {
        carrier.close(resolve)
        carrier.closeAllConnections()
      }),
  )
  const { port } = carrier.address()
  const routes = new Map([['/', 'DSH']]),
    disposers = []
  const ctx = {
    webServer: {
      host,
      port,
      protocol: 'http:',
      register(route) {
        assert.equal(route.path, '/aurabot/login')
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    get() {
      assert.fail('跳转不需要重新认证 DSH 会话')
    },
    effect(fn) {
      const dispose = fn()
      if (dispose) disposers.push(dispose)
    },
  }
  const listener = consoleListener(ctx, console)
  try {
    assert.deepEqual(listener.status(), { host, port })
    assert.equal(routes.get('/'), 'DSH')
    const legacy = routes.get('/aurabot/login')
    const res = {
      setHeader() {},
      writeHead(status, headers) {
        assert.equal(status, 302)
        assert.equal(headers.Location, '/?aurabotTab=overview')
      },
      end(body) { assert.equal(body, undefined) },
    }
    legacy.handler({ method: 'GET' }, res)
    if (host !== '127.0.0.1') {
      const base = 'http://127.0.0.1:' + port
      const response = await fetch(base + '/aurabot/login', { redirect: 'manual' })
      assert.equal(
        response.headers.get('location'),
        'http://' + host + ':' + port + '/?aurabotTab=overview',
      )
      assert.equal((await fetch(base + '/connect', { redirect: 'manual' })).status, 404)
    }
  } finally {
    for (const dispose of disposers.reverse()) dispose()
  }
  assert.deepEqual([...routes.keys()], ['/'])
  assert.equal(await (await fetch('http://' + host + ':' + port)).text(), 'Harness')
})

test('启动器独立读取宿主启动参数', () => {
  assert.equal(launcherNetwork({ AURABOT_DATA_DIR: 'an-unrelated-directory' }).host, '127.0.0.1')
  assert.equal(launcherNetwork({ DSH_HOST: '10.0.0.10', DSH_PORT: '8787' }).host, '10.0.0.10')
  assert.equal(launcherNetwork({ DSH_HOST: '10.0.0.10' }).preferredPort, 7643)
  assert.equal(launcherNetwork({ DSH_HOST: '10.0.0.10', DSH_PORT: '8787' }).preferredPort, 8787)
})

test('旧版通配地址、网卡地址及新配置统一使用回环', () => {
  for (const host of ['0.0.0.0', '10.0.0.160', '127.0.0.1', undefined])
    assert.deepEqual(normalize({ consoleNetwork: { host } }).consoleNetwork, { host: '127.0.0.1' })
})

test('Pocket 安装和启用由所有者触发，并发点击只执行一次', async () => {
  let installed = false,
    enabled = false
  const calls = []
  const manager = {
    listBundles: async () =>
      installed ? [{ name: 'dsh-pocket', availability: 'profile', enabled }] : [],
    installBundle: async (name, opts) => {
      calls.push(['install', name, opts])
      installed = enabled = true
      return { application: 'applied' }
    },
    setBundleEnabled: async (name, on) => {
      calls.push(['enable', name, on])
      enabled = on
      return { application: 'applied' }
    },
  }
  const connection = { admit: (req) => ({ peer: { principal: { kind: req.kind } } }) }
  const listener = consoleListener(
    { effect() {}, get: (key) => (key === 'connection' ? connection : manager) },
    console,
  )
  const request = { method: 'POST', kind: 'owner' }
  for (const invalid of [
    { ...request, kind: 'guest' },
    { ...request, method: 'GET' },
  ])
    assert.equal((await listener.enablePocket(invalid)).ok, false)
  assert.deepEqual(calls, [])
  await Promise.all([listener.enablePocket(request), listener.enablePocket(request)])
  await listener.enablePocket(request)
  enabled = false
  await listener.enablePocket(request)
  assert.deepEqual(calls, [
    ['install', 'dsh-pocket', { enabled: true }],
    ['enable', 'dsh-pocket', true],
  ])
})

test('局域网入口实测绑定当前实例、端口和页面，拒绝已关闭的 Pocket 及普通网页', async (t) => {
  const ip = Object.values(networkInterfaces())
    .flat()
    .find(
      (row) =>
        row && !row.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(row.address),
    )?.address
  if (!ip) return t.skip('需要局域网 IPv4 网卡')
  const origin = 'http://127.0.0.1:8787'
  const server = { host: '127.0.0.1', port: 8787, getOrigin: () => origin }
  const pocket = {
    proxyRunning: true,
    lanEnabled: true,
    dshPort: 8787,
    lanAuthEnabled: true,
    proxyPort: 7654,
    lanUrl: 'http://' + ip + ':7654',
    lanCandidates: [ip, '203.0.113.1'],
  }
  const req = { headers: { host: '127.0.0.1:8787', cookie: 'test-cookie' } }
  let html = '<title>DSH Pocket · 访问验证</title><form action="/pocket-login">'
  let probes = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url) === origin + '/dsh-pocket/pocket.status') {
      assert.equal(options.headers.cookie, 'test-cookie')
      return Response.json({
        rpcId: JSON.parse(options.body).rpcId,
        result: { ok: true, value: pocket },
      })
    }
    probes++
    assert.equal(String(url), pocket.lanUrl + '/?aurabotTab=global')
    assert.equal(options.headers, undefined)
    return new Response(html, { headers: { 'content-type': 'text/html' } })
  })
  const detect = () => detectLanConsole(server, 'test-instance', req)
  assert.deepEqual(await detect(), {
    urls: [pocket.lanUrl + '/?aurabotTab=global'],
    provider: 'DSH Pocket',
    access: 'pocket-pin',
  })
  html = '<title>Unrelated service</title>'
  assert.equal(await detect(), null)
  pocket.dshPort = 9000
  assert.equal(await detect(), null)
  pocket.dshPort = 8787
  pocket.lanEnabled = false
  assert.equal(await detect(), null)
  assert.equal(probes, 2)
})
