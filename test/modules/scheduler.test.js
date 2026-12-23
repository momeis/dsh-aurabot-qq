import test from 'node:test'
import assert from 'node:assert/strict'
import { createScheduler, cronNext, intervalMs } from '../../src/core/module/kernel/scheduler.ts'
import { packagesOf } from '../../src/core/runtime/releases.ts'
import { evidence } from '../../packages/app/panel/system/behavior.ts'
import { lifecycle } from '../../packages/app/runtime/lifecycle.ts'
import { setTimeout as wait } from 'node:timers/promises'
test('调度：按本地时钟执行、跳过无效日期，限制并发并回收', async () => {
  const next = cronNext('0 3 * * *')
  assert.equal(next(+new Date(2026, 0, 1, 3)), +new Date(2026, 0, 2, 3))
  assert.equal(cronNext('*/15 0-5 * * 1,3')(+new Date(2026, 11, 13, 4)), +new Date(2026, 11, 14))
  assert.throws(() => cronNext('0 3 31 2 *')(Date.now()))
  assert.throws(() => intervalMs('0s'))
  assert.equal(intervalMs('60s'), 60000)
  const tasks = createScheduler(1),
    off = []
  const service = tasks.bind(
    'test',
    (fn) => {
      off.push(fn)
      return fn
    },
    async (fn) => fn(),
  )
  let signal
  const pending = Promise.withResolvers()
  service.every('测试', '1ms', async (s) => {
    signal = s
    await pending.promise
  })
  await wait(15)
  let count = 0
  service.at('检查', Date.now(), () => count++)
  service.cron('复查', '0 3 * * *', () => count++)
  await wait(15)
  assert.equal(count, 0)
  assert.ok(tasks.list().some((r) => r.state === '排队'))
  off[0]()
  assert.equal(signal.aborted, true)
  pending.resolve()
  await wait(15)
  assert.equal(count, 1)
  assert.equal(tasks.list().length, 1)
  off.forEach((fn) => fn())
  assert.deepEqual(tasks.list(), [])
})
test('只收录正确仓库、正确版本、具有哈希的 V2 包', () => {
  const repo = 'aureth-labs/dsh-aurabot',
    tag_name = 'v2.0.0-beta.30'
  const name = 'aurabot-2.0.0-beta.30.tgz'
  const asset = {
    state: 'uploaded',
    name,
    browser_download_url:
      'https://github.com/' + repo + '/releases/download/' + tag_name + '/' + name,
    digest: 'sha256:' + '1'.repeat(64),
    size: 234,
  }
  const rows = [
    asset,
    { ...asset, digest: '' },
    { ...asset, browser_download_url: 'https://example.com/' + name },
  ].map((a) => ({ tag_name, assets: [a] }))
  assert.deepEqual(
    packagesOf(rows, repo, 'v', true).map((r) => r.version),
    ['2.0.0-beta.30'],
  )
})
test('行为查询只选择短且相关的日志', () => {
  const rows = Array.from({ length: 42 }, (_, time) => ({
    area: 'chat',
    time,
    text: '跳过群聊 ' + 'x'.repeat(400),
  }))
  rows.push({ area: 'chat', time: 43, text: '群聊 cookie=private' })
  const lines = evidence(rows, '为什么跳过群聊')
  assert.equal(lines.length, 9)
  assert.ok(lines.every((l) => l.length <= 180 && !l.includes('private')))
  assert.equal(evidence(rows, '图片').length, 0)
})
test('运行服务按相反顺序清理，失败不影响其他服务，重复停机无副作用', async () => {
  const log = []
  const s = lifecycle(() => log.push('warn'))
  s.register(() => () => log.push(1))
  s.register(() => () => {
    throw Error()
  })
  s.register(() => () => log.push(3))
  s.start()
  await s.stop()
  await s.stop()
  assert.deepEqual(log, [3, 'warn', 1])
})

test('切换时区后只调整尚未到期的日历任务', (t) => {
  const previous = process.env.TZ
  const now = Date.UTC(2026, 0, 1)
  t.mock.method(Date, 'now', () => now)
  const tasks = createScheduler()
  const service = tasks.bind('clock', (off) => {
    t.after(off)
    return off
  }, async (fn) => fn())
  t.after(() => {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'UTC'
  const hour = 3600000
  const dates = () => tasks.list().map(row => (row.next - now) / hour)
  service.every('间隔', hour * 4, () => {})
  service.at('预约', now + hour * 5, () => {})
  const cancel = service.cron('每天九点', '0 9 * * *', () => {})
  assert.deepEqual(dates(), [4, 5, 9])
  process.env.TZ = 'Asia/Shanghai'
  tasks.rescheduleCron()
  assert.deepEqual(dates(), [1, 4, 5])
  cancel()
  tasks.rescheduleCron()
  assert.deepEqual(dates(), [4, 5])
})
