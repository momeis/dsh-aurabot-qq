import { tempV2Dir } from '../../helpers/v2-data.js'

import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let createPurpose
let normalize
const OWNER = '10000001'

before(async () => {
  ;({ createPurpose } = await import('../../../packages/modules/purpose/impl/module/index.ts'))
  ;({ normalize } = await import('../../../src/core/config/index.ts'))
})

beforeEach(() => {
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'aurabot-p2b-'))
})

function textOf(at) {
  const d = new Date(at)
  const two = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}
const intentionsPath = () => join(process.env.AURABOT_DATA_DIR, 'purpose', 'intentions.json')

function setup({ remind = {}, extPurpose = {}, onTurnEnd = () => ({ ok: true, raw: '/' }) } = {}) {
  const cfg = normalize({
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    speakUp: {
      awakeFrom: 0,
      awakeTo: 24,
      idleMinutes: 9999,
      maxPerDay: 0,
      reminderEnabled: true,
      ...remind,
    },
    ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0, ...extPurpose } },
  })
  const pushed = []
  const hub = {
    lastOwnerChatAt: 0,
    lastChatAt: 0,
    lastBotToOwner: { at: 0, text: '' },
    chatLogDays: () => [],
    chatLogOf: () => [],
    async runTurnInChat(chat, text, opts) {
      assert.equal(opts.noTools && opts.suppressDelivery, true)
      pushed.push({ chat, text })
      return onTurnEnd()
    },
    async runSystemTurn() {
      return '嗯'
    },
    async deliver(chatId, text, opts = {}) {
      pushed.push({ chatId, text })
      return { missedAt: [], failed: 0, errors: [], sent: text }
    },
  }
  const p = createPurpose({
    socialRandom: () => 0.8,
    getConfig: () => cfg,
    setConfig: (next) => {
      Object.assign(cfg, next)
    },
    hub,
    log: { info() {}, warn() {} },
    isMuted: () => false,
    mood: () => null,
    memory: () => ({ list: () => [] }),
    personaText: () => '',
    use: () => null,
    pet: () => null,
  })
  return { p, cfg, pushed, hub }
}

async function makeDue(p, note = '问主人晚饭吃了没', file = intentionsPath()) {
  const at = Date.now() + 3600_000
  const r = p.addIntention(textOf(at), note, 'follow-up')
  assert.equal(r.ok, true)
  const list = JSON.parse(readFileSync(file, 'utf8'))
  const item = list.find((x) => x.id === r.id)
  item.at = Date.now() - 1000
  item.atText = textOf(item.at)
  item.nextAt = item.at
  item.expiresAt = Date.now() + 14 * 60_000
  writeFileSync(file, JSON.stringify(list))
  return r
}

test('小闹钟开关键冻结在 speakUp.reminderEnabled（默认开启、上限 5、硬顶 10）', () => {
  const c = normalize({}).speakUp
  assert.equal(c.reminderEnabled, true)
  assert.equal(c.reminderLimit, 5)
  assert.equal(c.reminderRetry, true)
  assert.equal(normalize({ speakUp: { reminderLimit: 99 } }).speakUp.reminderLimit, 10)
  assert.equal(normalize({ speakUp: { reminderLimit: 0 } }).speakUp.reminderLimit, 1)
})

test('设定提醒必须用 yyyy-mm-dd HH:MM，过去时间拒绝', () => {
  const { p } = setup()
  assert.equal(p.addReminder('明天五点半', '问晚饭').ok, false)
  const past = p.addReminder('2020-01-01 00:00', '旧提醒')
  assert.equal(past.ok, false)
  assert.match(past.message, /已经过去/)
})

test('目的引擎显式关着时不能设闹钟（迁移后的归属闸）', () => {
  const { p } = setup({ extPurpose: { enabled: false } })
  const r = p.addReminder(textOf(Date.now() + 3600_000), '问晚饭')
  assert.equal(r.ok, false)
  assert.match(r.message, /目的引擎没开启/)
  assert.equal(p.closeReminder('x').ok, false)
})

test('到上限时返回「你设定的提醒太多了」', () => {
  const { p } = setup({ remind: { reminderLimit: 1 } })
  const at = Date.now() + 3600_000
  assert.equal(p.addReminder(textOf(at), '第一条').ok, true)
  const second = p.addReminder(textOf(at + 60_000), '第二条')
  assert.equal(second.ok, false)
  assert.equal(second.message, '你设定的提醒太多了')
})

test('到点触发系统提醒（purpose.tick），成功后从列表删除', async () => {
  const { p, pushed } = setup()
  await makeDue(p)
  await p.tick()
  assert.equal(pushed.length, 1)
  assert.match(pushed[0].text, /系统提醒/)
  assert.match(pushed[0].text, /问主人晚饭吃了没/)
  assert.equal(p.state().intentions.length, 0)

  assert.ok(existsSync(intentionsPath()), '待复看念头独立保存到 intentions.json')
})

test('触发失败保留 15 分钟；重试开关关闭时直接丢弃', async () => {
  const { p, cfg } = setup({ onTurnEnd: () => ({ ok: false, error: '模型调用失败' }) })
  await makeDue(p)
  await p.tick()
  const left = p.state().intentions
  assert.equal(left.length, 1)
  assert.equal(left[0].attempts, 1)
  assert.ok(left[0].nextAt > Date.now())

  cfg.speakUp.reminderRetry = false
  const list = JSON.parse(readFileSync(intentionsPath(), 'utf8'))
  list[0].nextAt = Date.now() - 1
  writeFileSync(intentionsPath(), JSON.stringify(list))
  await p.tick()
  assert.equal(p.state().intentions.length, 0)
})

test('可以手动关闭指定提醒', () => {
  const { p } = setup()
  const r = p.addReminder(textOf(Date.now() + 3600_000), '带伞')
  assert.equal(r.ok, true)
  assert.equal(p.closeReminder(r.id).ok, true)
  assert.equal(p.state().reminders.length, 0)
  assert.equal(p.closeReminder('missing').ok, false)
})

test('当天聊天不撤销问候，到点优先送达明确预约，再由人格决定', async (t) => {
  const base = new Date(2026, 11, 10, 23).getTime()
  t.mock.method(Date, 'now', () => base)
  const { p, hub, pushed } = setup({ onTurnEnd: () => ({ ok: true, raw: '<message>该打卡啦</message>' }) })
  const at = new Date(2026, 11, 11, 8).getTime()
  assert.ok(p.addIntention(textOf(at), '给小学道早安', 'greeting').ok)
  assert.ok(p.addReminder(textOf(at), '八点打卡').ok)
  hub.lastOwnerChatAt = at - 10 * 60_000
  Date.now.mock.mockImplementation(() => at)
  await p.tick()
  assert.match(pushed[0].text, /精确预约.*八点打卡.*10 分钟前/s)
  assert.equal(pushed[1].text, '<message>该打卡啦</message>')
  await p.tick()
  assert.match(pushed[2].text, /自主计划.*刚刚已经聊过.*没有收到回复/s)
  assert.equal(p.state().intentions.length, 0)
  assert.equal(p.state().reminders.length, 0)
})

test('周期预约按本地日历推进，沉默不重试，离线错过多轮后只唤醒当前一轮', async t => {
  const at = (day, hour = 9) => new Date(2026, 11, day, hour).getTime()
  let clock = at(1, 8)
  t.mock.method(Date, 'now', () => clock)
  const { p, pushed, hub } = setup()
  const plan = p.addReminder(textOf(at(1)), '每天问候', '', 'daily')
  assert.ok(plan.ok)
  assert.equal(p.addReminder(textOf(at(1)), '无效', '', 'other').ok, false)
  clock = at(1)
  await Promise.all([p.tickAppointments(), p.tickAppointments()])
  assert.equal(pushed.length, 1)
  assert.match(pushed[0].text, /周期任务到点/)
  assert.equal(p.reminders()[0].nextAt, at(2))
  assert.equal(p.reminders()[0].attempts, 0)
  clock = at(6)
  hub.runTurnInChat = async () => ({ ok: true, raw: '<message>今天有空一起吃饭吗？</message>' })
  await p.tickAppointments()
  assert.equal(pushed.length, 2)
  assert.match(pushed[1].text, /今天有空一起吃饭吗/)
  assert.equal(p.reminders()[0].nextAt, at(7))
  assert.equal(p.closeReminder(plan.id).ok, true)
  const weekly = p.addReminder(textOf(at(7)), '每周问候', '', 'weekly')
  clock = at(7)
  await p.tickAppointments()
  assert.equal(p.reminders()[0].nextAt, at(14))
  assert.equal(p.closeReminder(weekly.id).ok, true)
})

test('精确预约可以静默，模型出错依照重试设置处理，生成时取消则丢弃草稿', async t => {
  let clock = new Date(2026, 11, 2, 8).getTime()
  t.mock.method(Date, 'now', () => clock)
  const { p, pushed, hub } = setup()
  const add = () => p.addReminder(textOf(clock + 60000), '叫我起床')
  add()
  clock += 60000
  await p.tickAppointments()
  assert.equal(p.reminders().length, 0)
  assert.equal(pushed.length, 1)
  const plan = add()
  hub.runTurnInChat = async () => ({ ok: false, error: '生成失败' })
  clock += 60000
  await p.tickAppointments()
  assert.equal(p.reminders()[0].attempts, 1)
  hub.runTurnInChat = async () => {
    assert.ok(p.closeReminder(plan.id).ok)
    return { ok: true, raw: '<message>过期草稿</message>' }
  }
  clock += 300000
  await p.tickAppointments()
  assert.equal(p.reminders().length, 0)
  assert.equal(pushed.length, 1)
})
