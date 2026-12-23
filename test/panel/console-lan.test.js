import test from 'node:test'
import assert from 'node:assert/strict'
import { createHttp } from '../../packages/app/http.ts'

test('DSH 管理路由复用已认证的会话，重装后的默认网络设置不再阻止代理和局域网访问', async () => {
  const routes = new Map()
  const ctx = {
    effect: (fn) => fn(),
    get: () => assert.fail('不能重复调用宿主认证'),
    webServer: { register: (route) => routes.set(route.path, route) },
  }
  const prefix = '/aurabot/api'
  const http = createHttp({
    ctx, prefix,
    getConfig: () => ({ consoleNetwork: { host: '127.0.0.1' } }),
    log: { warn() {} },
    getMods: () => ({ routeAccess: () => 'panel', handle: () => ({ ok: true }) }),
  })
  for (const path of ['/panel/bootstrap', '/panel/state', '/panel/config', '/save'])
    http.route(path, () => ({ ok: true }))
  const owner = { principal: { kind: 'owner' } }
  const call = async (path, peer, origin = '', host = 'bot.example') => {
    const req = {
      url: prefix + path, method: origin ? 'POST' : 'GET',
      headers: { host, origin, 'x-forwarded-for': '127.0.0.1' },
      socket: { remoteAddress: '10.1.2.8', localAddress: '10.1.2.3' },
      peer: owner,
    }
    const res = { statusCode: 200, end() {} }
    const route = routes.get(req.url) || routes.get(prefix)
    assert.notEqual(route.auth, 'anonymous')
    await route.handler(req, res, peer)
    return res.statusCode
  }
  for (const path of ['/panel/bootstrap', '/panel/state', '/panel/config', '/plugin/settings']) {
    assert.equal(await call(path, owner), 200)
    assert.equal(await call(path, owner, '', '10.1.2.3:8787'), 200)
    assert.equal(await call(path, undefined), 403)
    assert.equal(await call(path, { principal: { kind: 'guest' } }), 403)
    assert.equal(await call(path, { ...owner, signal: AbortSignal.abort() }), 403)
  }
  for (const path of ['/save', '/plugin/settings']) {
    assert.equal(await call(path, owner, 'https://bot.example'), 200)
    assert.equal(await call(path, owner, 'https://other.example'), 403)
    assert.equal(await call(path, owner, 'https://bot.example:9000'), 403)
  }
})
