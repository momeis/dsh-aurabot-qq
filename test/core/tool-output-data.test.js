import test from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '../../src/tools/index.ts'

async function run(result, overrides = {}) {
  const tool = defineTool({ name: 'sample', description: '测试', execute: () => result, ...overrides })
  const value = await tool.execute()
  return tool.output.render({}, value)[0].text
}

test('社区工具缺少说明时向模型返回结构化数据，保留空数组、警告与零值', async () => {
  const data = { actor: { status: '在线', balance: 0 }, tools: [], warning: '未签到' }
  assert.deepEqual(JSON.parse(await run({ ok: true, ...data })), data)
  assert.deepEqual(JSON.parse(await run({ ok: true, message: '  ', data })), { data })
  assert.equal(await run({ ok: true }), '✓')
  assert.equal(await run('签到成功'), '签到成功')
  assert.equal(await run(false), 'false')
  assert.deepEqual(JSON.parse(await run([1, 2])), [1, 2])
})

test('明确结果、失败、异常以及自定义渲染保持优先', async () => {
  assert.equal(await run({ message: '只展示这句', other: 1 }), '只展示这句')
  assert.equal(await run({ ok: false, message: '不可用', other: 1 }), '✗ 不可用')
  assert.equal(await run({ ok: false, other: 1 }), '✗ 没成功')
  assert.equal(await run(null, { execute() { throw Error('异常') } }), '✗ 异常')
  assert.equal(await run({ actor: {} }, { render: () => [{ type: 'text', text: '自定义' }] }), '自定义')
})

test('自动展开的数据限制长度并遮盖凭据', async () => {
  const text = await run({ data: { apiKey: 'abc', cookie: 'hidden', token: 'xyz' }, note: 'x'.repeat(6000) })
  assert.ok(text.length <= 4000)
  assert.match(text, /已截断/)
  assert.doesNotMatch(text, /abc|hidden|xyz/)
})
