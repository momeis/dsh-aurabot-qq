import assert from 'node:assert/strict'
import test from 'node:test'
import { panelGet } from '../../client/core/api/api.ts'

test('面板启动保留非 JSON 错误的 HTTP 状态与权限信息，重试后可以恢复', async (t) => {
  const path = '/panel/bootstrap'
  const replies = [
    new Response('<html>', { status: 404 }),
    new Response('Forbidden', { status: 403 }),
    new Response('Bad gateway', { status: 502 }),
    Response.json({ code: 'BOOTSTRAPPING' }, { status: 503 }),
    new Response('<html>'),
    Response.json({ ok: true }),
  ]
  t.mock.method(globalThis, 'fetch', async () => replies.shift())
  const missing = await panelGet(path)
  assert.match(missing.message, /panel\/bootstrap.*HTTP 404.*Harness/)
  const forbidden = await panelGet(path)
  assert.equal(forbidden.code, 'AUTH')
  assert.match(forbidden.message, /panel\/bootstrap.*HTTP 403.*DSH/)
  assert.match((await panelGet(path)).message, /HTTP 502/)
  assert.equal((await panelGet(path)).code, 'BOOTSTRAPPING')
  assert.match((await panelGet(path)).message, /JSON/)
  assert.equal((await panelGet(path)).ok, true)
})
