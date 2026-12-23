import { promptMessage, textElements } from '../../packages/modules/chat/format/prompt-message.ts'
import { mapMessage } from '../../packages/adapters/qq/onebot-v11/src/bot.ts'
const flatHistory = (rows, ...args) =>
  formatHistory(
    rows.filter(Boolean).map((row) => mapMessage(row, 'room')),
    ...args,
  )
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clockAt, clockLabel } from '../../src/chat/reply/index.ts'
import { flatHistory as formatHistory } from '../../packages/modules/chat/history.ts'
import { hubSource } from '../helpers/hub-source.js'

import { processClock, timeZoneId } from '../../src/core/support/time/time-zone.ts'
import { currentTimeStamp } from '../../src/chat/reply/context/time-context.ts'

const zone = processClock()
zone('Asia/Shanghai')
test.after(() => zone(''))

test('切换本地时区时插件、历史与模型看到同一时间，卸载恢复原时区', t => {
  const clock = processClock()
  t.after(() => clock(''))
  const ms = Date.UTC(2026, 10, 9, 0, 5)
  clock('UTC')
  assert.equal(new Date(ms).getHours(), 0)
  assert.equal(clockAt(ms), '00:05')
  assert.match(currentTimeStamp(new Date(ms)), /00:05/)
  clock('America/New_York')
  assert.equal(clockAt(ms), '19:05')
  assert.equal(clockAt(Date.UTC(2026, 6, 9, 0, 5)), '20:05')
  assert.equal(timeZoneId('../../etc/passwd'), '')
  clock('')
  assert.equal(clockAt(ms), '08:05')
})

test('同步上海时区后钟点压成 HH:MM', () => {
  assert.equal(clockAt(Date.UTC(2026, 10, 9, 13, 34)), '21:34')
  assert.equal(clockAt(Date.UTC(2026, 10, 9, 0, 5)), '08:05')
  assert.equal(clockAt(Date.UTC(2026, 10, 9, 16, 1)), '00:01')
  assert.match(clockAt(), /^\d{2}:\d{2}$/)

  assert.match(clockAt(undefined), /^\d{2}:\d{2}$/)
  assert.match(clockAt(0), /^\d{2}:\d{2}$/)
})

test('私聊与群聊拼提示词时都带上钟点', () => {
  const now = Date.now()
  for (const prefix of ['【私聊】', '【群聊】']) {
    const row = { t: now, uid: '123', nick: '甲', mid: '42' }
    const formatted = promptMessage(row, textElements('在吗'), undefined, prefix)
    assert.ok(
      formatted.includes(
        `<message id="42" userId="123" userName="甲" time="${clockLabel(now)}">在吗</message>`,
      ),
    )
    assert.ok(formatted.startsWith(prefix))
  }
})

test('跨天时补日期：昨天 / 更早 / 跨年', async () => {
  const { clockLabel } = await import('../../src/chat/reply/index.ts')

  const now = Date.UTC(2026, 10, 9, 15, 34)
  assert.equal(clockLabel(Date.UTC(2026, 10, 9, 15, 0), now), '23:00')
  assert.equal(clockLabel(Date.UTC(2026, 10, 8, 15, 5), now), '昨天 23:05')
  assert.equal(clockLabel(Date.UTC(2026, 10, 6, 1, 30), now), '11-06 09:30')
  assert.equal(clockLabel(Date.UTC(2025, 11, 31, 15, 59), now), '2025-12-31 23:59')

  const after = Date.UTC(2026, 10, 9, 16, 10)
  assert.equal(clockLabel(Date.UTC(2026, 10, 9, 15, 50), after), '昨天 23:50')
  assert.equal(clockLabel(Date.UTC(2026, 10, 9, 16, 5), after), '00:05')
})

test('补看历史与跨会话转达也带时间标签', () => {
  const hub = hubSource()

  const now = Date.UTC(2026, 10, 9, 15, 34)
  const rows = flatHistory(
    [
      { user_id: 10002, time: Date.UTC(2026, 10, 8, 15, 5) / 1000, message: '昨天的消息' },
      { user_id: 10002, message: '缺少时间的消息' },
    ],
    '10001',
    { clockLabel: (at) => clockLabel(at, now) },
  )
  assert.match(
    rows[0],
    /^<message userId="10002" userName="10002" time="昨天 23:05">昨天的消息<\/message>$/,
  )
  assert.match(rows[1], /^<message userId="10002" userName="10002">缺少时间的消息<\/message>$/)

  assert.match(hub, /earlier\.map\(\(x\) => `\$\{clockLabel\(x\.at\)\} 你：\$\{x\.text\}`\)/)
  assert.doesNotMatch(hub, /toTimeString\(\)\.slice\(0, 5\)/)
})

test('秒级时间戳（OneBot 的 time）也能喂给 clockLabel', async () => {
  const { clockLabel } = await import('../../src/chat/reply/index.ts')
  const now = Date.UTC(2026, 10, 9, 15, 34)
  const sec = Math.floor(Date.UTC(2026, 10, 8, 15, 5) / 1000) * 1000
  assert.equal(clockLabel(sec, now), '昨天 23:05')
})
