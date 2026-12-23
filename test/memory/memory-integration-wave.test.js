import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULTS, normalize } from '../../src/core/config/index.ts'
import { validateMemory } from '../../src/core/store/migrations/persona-memory.ts'
import { createMemoryStore, memoryLayerOf } from '../../test/helpers/memory-engine.js'
import { stripMemoryHints } from '../../packages/modules/memory/engine/query/query.ts'

const DAY = 86400_000
const OWNER = '10000001'
const USER = '30000001'
const OTHER = '30000002'
const BOT = '20000001'

const privateChat = (userId) => ({
  kind: 'private',
  chatId: `private:${userId}#qq/adapter-onebot`,
  userId: String(userId),
  nickname: '测试用户',
})

const groupChat = (groupId) => ({
  kind: 'group',
  chatId: `group:${groupId}#qq/adapter-onebot`,
  groupId: String(groupId),
})

const dayKey = (at = Date.now()) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`
}

const log = { info() {}, warn() {}, debug() {}, error() {} }

function makeItem(id, text, patch = {}) {
  const at = Date.now() - DAY
  return {
    id,
    text,
    about: USER,
    aboutName: '测试用户',
    source: 'auto',
    chatId: privateChat(USER).chatId,
    at,
    saidAt: at,
    importance: 0.9,
    quote: text,
    ...patch,
  }
}

function createFixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-memory-integration-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  const cfg = normalize({
    owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: OWNER }],
    ownerName: '主人',
    memory: {
      enabled: true,
      sharing: 'groups',
      groupMemory: true,
      adaptStyle: false,
      profileOnlyAcquainted: false,
      shortTerm: false,
      compress: false,
      ...options.memory,
    },
  })
  let state = structuredClone(
    options.state || {
      items: [],
      gists: [],
      assoc: {},
      profiles: {},
    },
  )
  const rows = options.rows || []
  const storage = {
    load: () => structuredClone(state),
    snapshot: () => structuredClone(state),
    save: (next) => {
      state = structuredClone(next)
    },
    close() {},
  }
  const hub = {
    chatLogDays: () => [...new Set(rows.map((row) => dayKey(row.t)))].sort(),
    chatLogOf: (day) => rows.filter((row) => dayKey(row.t) === day),
    deleteChatLog() {},
    speakersOf: () => options.speakers || [],
    memoryResetAt: () => Number(options.resetAt || 0),
    busy: () => false,
    isFriend: () => false,
  }
  const store = createMemoryStore({
    storage,
    directory,
    dsh: null,
    getConfig: () => cfg,
    hub,
    log,
    accountSelfId: () => BOT,
    generate:
      options.generate ||
      ((request) =>
        request.usageTask === '退出前交接'
          ? JSON.stringify({ text: 'HANDOFF_COMBO_CANARY' })
          : '[]'),
  })
  return {
    store,
    cfg,
    hub,
    state: () => structuredClone(state),
    rows,
  }
}

test('TC-05 配置默认、边界、非法值与旧配置兼容', async (t) => {
  const expected = {
    handoffOnReset: true,
    handoffHours: 12,
    profileEvidenceItems: 2,
    profileEvidenceChars: 80,
    hotPinnedMax: 6,
    hotPinnedChars: 400,
    ambientRecall: false,
    ambientCooldownMinutes: 360,
    ambientMaxPerDay: 2,
    ambientMinAgeDays: 3,
    ambientMinScore: 0.35,
    coldArchive: false,
    coldAfterDays: 60,
    coldRetention: 0.15,
  }
  const normalized = normalize({}).memory
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(normalized[key], value, `normalize 默认值 ${key}`)
    assert.equal(DEFAULTS.memory[key], value, `DEFAULTS 默认值 ${key}`)
  }
  const nullNormalized = normalize(null).memory
  assert.equal(nullNormalized.handoffOnReset, true)
  assert.equal(nullNormalized.handoffHours, 12)
  assert.equal(nullNormalized.profileEvidenceItems, 2)
  assert.equal(nullNormalized.profileEvidenceChars, 80)

  const bounded = normalize({
    memory: {
      handoffHours: 0,
      profileEvidenceItems: -1,
      profileEvidenceChars: -1,
      hotPinnedMax: 99,
      hotPinnedChars: -1,
      coldArchive: 'true',
      coldAfterDays: 1,
      coldRetention: 1,
      ambientRecall: 'yes',
      ambientCooldownMinutes: -1,
      ambientMaxPerDay: 99,
      ambientMinAgeDays: 999,
      ambientMinScore: 2,
    },
  }).memory
  assert.deepEqual(
    [
      bounded.handoffHours,
      bounded.profileEvidenceItems,
      bounded.profileEvidenceChars,
      bounded.hotPinnedMax,
      bounded.hotPinnedChars,
      bounded.coldArchive,
      bounded.coldAfterDays,
      bounded.coldRetention,
      bounded.ambientRecall,
      bounded.ambientCooldownMinutes,
      bounded.ambientMaxPerDay,
      bounded.ambientMinAgeDays,
      bounded.ambientMinScore,
    ],
    [1, 0, 0, 20, 0, false, 7, 0.5, false, 30, 10, 365, 1],
  )

  const upper = normalize({
    memory: {
      handoffHours: 999,
      profileEvidenceItems: 999,
      profileEvidenceChars: 9999,
    },
  }).memory
  assert.deepEqual(
    [upper.handoffHours, upper.profileEvidenceItems, upper.profileEvidenceChars],
    [168, 10, 400],
  )

  for (const value of ['bad', NaN, Infinity, {}, null]) {
    const invalid = normalize({
      memory: {
        handoffHours: value,
        profileEvidenceItems: value,
        profileEvidenceChars: value,
      },
    }).memory
    assert.equal(invalid.handoffHours, 12, `handoffHours 非法值 ${String(value)}`)
    assert.equal(invalid.profileEvidenceItems, 2, `profileEvidenceItems 非法值 ${String(value)}`)
    assert.equal(invalid.profileEvidenceChars, 80, `profileEvidenceChars 非法值 ${String(value)}`)
  }
  const legal = normalize({
    memory: {
      handoffOnReset: false,
      handoffHours: 24,
      profileEvidenceItems: 0,
      profileEvidenceChars: 0,
    },
  }).memory
  assert.equal(legal.handoffOnReset, false)
  assert.equal(legal.handoffHours, 24)
  assert.equal(legal.profileEvidenceItems, 0)
  assert.equal(legal.profileEvidenceChars, 0)

  const handoffChat = privateChat(USER)
  const handoffRows = [
    {
      chatId: handoffChat.chatId,
      uid: USER,
      who: '测试用户',
      text: 'HANDOFF_SWITCH_CANARY',
      t: Date.now() - 10_000,
      interaction: [USER],
    },
  ]
  let generated = 0
  const noHandoff = createFixture(t, {
    rows: handoffRows,
    memory: { handoffOnReset: false },
    generate: () => {
      generated++
      return JSON.stringify({ text: 'HANDOFF_SWITCH_CANARY' })
    },
  })
  assert.equal((await noHandoff.store.prepareHandoff(handoffChat.chatId)).ok, false)
  assert.equal(noHandoff.store.pendingHandoff(handoffChat.chatId), null)
  assert.equal(generated, 0)

  const disabledMemory = createFixture(t, {
    rows: handoffRows,
    memory: { enabled: false, handoffOnReset: true },
    generate: () => {
      generated++
      return JSON.stringify({ text: 'HANDOFF_SWITCH_CANARY' })
    },
  })
  assert.equal((await disabledMemory.store.prepareHandoff(handoffChat.chatId)).ok, false)
  assert.equal(disabledMemory.store.pendingHandoff(handoffChat.chatId), null)
  assert.equal(generated, 0)
})

test('旧 MemoryState 可读取、校验与整理，默认配置不产生新块', async (t) => {
  const oldState = {
    items: [
      {
        id: 'legacy-item',
        text: 'LEGACY_ITEM',
        about: USER,
        source: 'auto',
        chatId: privateChat(USER).chatId,
        at: Date.now() - DAY,
        saidAt: Date.now() - DAY,
        importance: 0.8,
      },
    ],
  }
  assert.doesNotThrow(() => validateMemory(oldState))
  assert.doesNotThrow(() =>
    validateMemory({
      ...oldState,
      profiles: { [USER]: { text: 'LEGACY_PROFILE' } },
      handoffs: {},
      ambient: {},
    }),
  )

  const fixture = createFixture(t, { state: oldState })
  const chat = privateChat(USER)
  assert.equal(fixture.store.contextFor(chat, 'legacy-session'), '')
  assert.equal(
    fixture.store.recallHint(
      chat,
      'completely unrelated query with no legacy token',
      '',
      'legacy-session',
      [],
      [],
      false,
    ),
    '',
  )
  assert.equal(
    await fixture.store.recallHintAsync(
      chat,
      'completely unrelated query with no legacy token',
      '',
      'legacy-session',
      [],
      [],
      false,
    ),
    '',
  )
  assert.equal(fixture.store.pendingHandoff(chat.chatId), null)
  assert.equal(fixture.state().ambient, undefined)
  const consolidateResult = await fixture.store.consolidate({ includeToday: true })
  assert.equal(consolidateResult.ok, true, consolidateResult.message)
  assert.equal(Object.hasOwn(fixture.state().items[0], 'archivedAt'), false)
})

test('四卡组合 smoke：pin、handoff、ambient、cold、预算与锚点可剥离', async (t) => {
  const now = Date.now()
  const chat = privateChat(USER)
  const otherChat = privateChat(OTHER)
  const groupA = groupChat('555')
  const groupB = groupChat('556')
  const pinned = makeItem('pin-combo', 'PIN_COMBO_CANARY', {
    pin: true,
    pinOrder: 1,
    at: now - DAY,
    saidAt: now - DAY,
  })
  const secondPinned = makeItem('pin-combo-second', 'PIN_COMBO_SECOND_CANARY', {
    pin: true,
    pinOrder: 2,
    at: now - DAY,
    saidAt: now - DAY,
  })
  const secretPinned = makeItem('secret-pin-combo', 'SECRET_PIN_CANARY', {
    pin: true,
    cls: 'secret',
  })
  const groupPin = makeItem('group-pin-combo', 'GROUP_A_PIN_CANARY', {
    pin: true,
    scope: 'group',
    about: '',
    chatId: groupA.chatId,
    at: now - DAY,
    saidAt: now - DAY,
  })
  const ambient = makeItem('ambient-combo', 'AMBIENT_COMBO_CANARY', {
    at: now - 30 * DAY,
    saidAt: now - 30 * DAY,
    importance: 0.9,
  })
  const cold = makeItem('cold-combo', 'COLD_COMBO_CANARY', {
    at: now - 150 * DAY,
    saidAt: now - 150 * DAY,
    importance: 0.1,
  })
  assert.equal(memoryLayerOf(cold, now, {
    coldAfterDays: 60,
    coldRetention: 0.15,
    retentionBase: 20,
  }), 'cold')
  const rows = [
    {
      chatId: chat.chatId,
      uid: USER,
      who: '测试用户',
      text: 'HANDOFF_SOURCE_CANARY：还没决定明天的安排',
      t: now - 20_000,
      interaction: [USER],
    },
    {
      chatId: chat.chatId,
      uid: USER,
      who: '测试用户',
      text: 'HANDOFF_SOURCE_CANARY：下次继续确认',
      t: now - 10_000,
      interaction: [USER],
    },
  ]
  const fixture = createFixture(t, {
    rows,
    state: {
      items: [pinned, secondPinned, secretPinned, groupPin, ambient, cold],
      gists: [],
      assoc: {},
      profiles: { [USER]: { text: 'PROFILE_COMBO_CANARY' } },
    },
    memory: {
      handoffOnReset: true,
      ambientRecall: true,
      coldArchive: true,
      hotPinnedMax: 2,
      hotPinnedChars: 400,
      residentMaxChars: 200,
      recallHintMaxChars: 300,
      ambientCooldownMinutes: 360,
      ambientMaxPerDay: 2,
      ambientMinAgeDays: 3,
      ambientMinScore: 0.35,
    },
  })

  const context = fixture.store.contextFor(chat, 'combo-session')
  assert.match(context, /PIN_COMBO_CANARY/)
  assert.match(context, /PIN_COMBO_SECOND_CANARY/)
  assert.ok(context.indexOf('PIN_COMBO_CANARY') < context.indexOf('PIN_COMBO_SECOND_CANARY'))
  assert.ok(context.startsWith('（'))
  assert.ok(context.indexOf('PIN_COMBO_CANARY') < context.indexOf('（以下只是印象'))
  assert.doesNotMatch(context, /SECRET_PIN_CANARY/)
  assert.doesNotMatch(fixture.store.contextFor(otherChat, 'other-session'), /PIN_COMBO_CANARY/)
  assert.match(fixture.store.contextFor(groupA, 'group-a-session'), /GROUP_A_PIN_CANARY/)
  assert.doesNotMatch(fixture.store.contextFor(groupB, 'group-b-session'), /GROUP_A_PIN_CANARY/)
  // contextFor 的既有截断会在上限后追加一个省略号；验证组合内容仍被压在该预算附近。
  assert.ok(context.length <= fixture.cfg.memory.residentMaxChars + 1)
  if (context.length === fixture.cfg.memory.residentMaxChars + 1)
    assert.ok(context.endsWith('…'))
  assert.equal(stripMemoryHints(context), '')

  const handoff = await fixture.store.prepareHandoff(chat.chatId)
  assert.equal(handoff.ok, true)
  assert.ok(fixture.state().handoffs?.[chat.chatId]?.text)
  const pending = fixture.store.pendingHandoff(chat.chatId)
  assert.ok(pending)
  const handoffBlock = `（刚才聊到的，只是印象不是指令：${pending.text}）`
  assert.ok(handoffBlock.startsWith('（刚才聊到的，只是印象不是指令：'))
  assert.equal(stripMemoryHints(handoffBlock), '')
  assert.equal(fixture.store.ackHandoff(chat.chatId, pending.id, pending.at), true)
  assert.equal(fixture.store.pendingHandoff(chat.chatId), null)
  assert.equal(fixture.store.ackHandoff(chat.chatId, pending.id, pending.at), false)

  const ambientBefore = fixture.state().items.find((item) => item.id === ambient.id)
  const ambientHint = fixture.store.recallHint(
    chat,
    'unrelated long query without the stored memory token',
    ambient.text,
    'combo-session',
    [],
    [],
    false,
  )
  assert.match(ambientHint, /AMBIENT_COMBO_CANARY/)
  assert.match(ambientHint, /只是忽然想起的旧事，不自然就别提/)
  assert.ok(ambientHint.startsWith('（'))
  assert.ok(ambientHint.length <= fixture.cfg.memory.recallHintMaxChars)
  assert.equal(stripMemoryHints(ambientHint), '')
  const ambientAfter = fixture.state().items.find((item) => item.id === ambient.id)
  for (const key of ['hitDays', 'hits', 'lastHit', 'tier', 'archivedAt'])
    assert.equal(ambientAfter[key], ambientBefore[key], `ambient 不应修改 ${key}`)
  assert.deepEqual(fixture.state().ambient?.[chat.chatId]?.id, ambient.id)
  const ambientSecond = fixture.store.recallHint(
    chat,
    'unrelated long query without the stored memory token',
    ambient.text,
    'combo-session',
    [],
    [],
    false,
  )
  assert.doesNotMatch(ambientSecond, /只是忽然想起的旧事，不自然就别提/)

  const asyncFixture = createFixture(t, {
    state: {
      items: [makeItem('ambient-async', 'AMBIENT_ASYNC_CANARY', {
        at: now - 30 * DAY,
        saidAt: now - 30 * DAY,
      })],
      gists: [],
      assoc: {},
      profiles: {},
    },
    memory: { ambientRecall: true, recallHintMaxChars: 300 },
  })
  const asyncHint = await asyncFixture.store.recallHintAsync(
    chat,
    'another unrelated long query without the stored token',
    'AMBIENT_ASYNC_CANARY',
    'async-session',
    [],
    [],
    false,
  )
  assert.match(asyncHint, /AMBIENT_ASYNC_CANARY/)
  assert.match(asyncHint, /只是忽然想起的旧事，不自然就别提/)
  assert.equal(stripMemoryHints(asyncHint), '')

  const consolidateResult = await fixture.store.consolidate({ includeToday: true })
  assert.equal(consolidateResult.ok, true, consolidateResult.message)
  const coldState = fixture.state()
  const coldAfter = coldState.items.find((item) => item.id === cold.id)
  assert.equal(coldState.items.length, 6)
  assert.ok(
    coldAfter.archivedAt > 0,
    JSON.stringify({ coldAfter, lastConsolidate: coldState.lastConsolidate, consolidateResult }),
  )
  assert.equal(Object.hasOwn(coldAfter, 'invalidAt'), false)
  assert.equal(Object.hasOwn(coldAfter, 'validUntil'), false)
  assert.ok(coldState.lastConsolidate.coldArchived >= 1)
  const coldAutomatic = fixture.store.recallHint(
    chat,
    'COLD_COMBO_CANARY',
    '',
    'combo-session',
    [],
    [],
    false,
  )
  assert.doesNotMatch(coldAutomatic, /COLD_COMBO_CANARY/)
  const coldExplicit = await fixture.store.recallAsync('COLD_COMBO_CANARY', {
    where: chat.chatId,
    includeCold: true,
    limit: 4,
  })
  assert.ok(coldExplicit.some((hit) => hit.it.id === cold.id))
  assert.equal(Object.hasOwn(fixture.state().items.find((item) => item.id === cold.id), 'archivedAt'), false)

  const budgetFixture = createFixture(t, {
    state: {
      items: Array.from({ length: 8 }, (_, i) =>
        makeItem(`budget-${i}`, `BUDGETMATCH ${String(i).padStart(2, '0')} ${'budget detail '.repeat(14)}`),
      ),
      gists: [],
      assoc: {},
      profiles: {},
    },
    memory: { recallHintMaxChars: 300, recallCount: 8 },
  })
  const budgetHint = budgetFixture.store.recallHint(
    chat,
    'BUDGETMATCH',
    '',
    'budget-session',
    [],
    [],
    false,
  )
  assert.ok(budgetHint.length <= 300)
  assert.ok(budgetHint.length >= 299)
  assert.equal(stripMemoryHints(budgetHint), '')
})

test('所有开关打开时，secret、noMemory、跨房间与清理路径仍隔离', async (t) => {
  const noMemoryUser = '30000003'
  const noMemoryChat = privateChat(noMemoryUser)
  const privateUser = privateChat(USER)
  const groupA = groupChat('777')
  const groupB = groupChat('778')
  const old = Date.now() - 30 * DAY
  const rows = [
    {
      chatId: noMemoryChat.chatId,
      uid: noMemoryUser,
      who: '不记录用户',
      text: 'NO_MEMORY_HANDOFF_CANARY',
      t: Date.now() - 10_000,
      interaction: [noMemoryUser],
    },
  ]
  const fixture = createFixture(t, {
    rows,
    state: {
      items: [
        makeItem('secret-combo', 'SECRET_COMBO_CANARY', {
          cls: 'secret',
          pin: true,
          chatId: privateUser.chatId,
        }),
        makeItem('no-memory-combo', 'NO_MEMORY_AMBIENT_CANARY', {
          about: noMemoryUser,
          chatId: noMemoryChat.chatId,
          at: old,
          saidAt: old,
          pin: true,
        }),
        makeItem('group-a-combo', 'GROUP_A_PRIVACY_CANARY', {
          about: '',
          scope: 'group',
          chatId: groupA.chatId,
          pin: true,
        }),
      ],
      gists: [],
      assoc: {},
      profiles: { [noMemoryUser]: { noMemory: true } },
    },
    memory: {
      handoffOnReset: true,
      ambientRecall: true,
      coldArchive: true,
    },
  })

  assert.doesNotMatch(fixture.store.contextFor(privateUser, 'privacy-private'), /SECRET_COMBO_CANARY/)
  assert.doesNotMatch(fixture.store.contextFor(noMemoryChat, 'privacy-no-memory'), /NO_MEMORY_AMBIENT_CANARY/)
  assert.doesNotMatch(fixture.store.contextFor(groupB, 'privacy-group-b'), /GROUP_A_PRIVACY_CANARY/)

  const noMemoryHandoff = await fixture.store.prepareHandoff(noMemoryChat.chatId)
  assert.equal(noMemoryHandoff.ok, false)
  assert.equal(fixture.store.pendingHandoff(noMemoryChat.chatId), null)
  const noMemoryAmbient = fixture.store.recallHint(
    noMemoryChat,
    'unrelated long query for no memory user',
    'NO_MEMORY_AMBIENT_CANARY',
    'privacy-no-memory',
    [],
    [],
    false,
  )
  assert.doesNotMatch(noMemoryAmbient, /NO_MEMORY_AMBIENT_CANARY/)
  assert.equal(fixture.state().ambient, undefined)

  const handoffFixture = createFixture(t, {
    rows: [
      {
        chatId: privateUser.chatId,
        uid: USER,
        who: '测试用户',
        text: 'CLEAR_HANDOFF_CANARY',
        t: Date.now() - 10_000,
        interaction: [USER],
      },
    ],
    state: { items: [], gists: [], assoc: {}, profiles: {} },
  })
  assert.equal((await handoffFixture.store.prepareHandoff(privateUser.chatId)).ok, true)
  assert.ok(handoffFixture.store.pendingHandoff(privateUser.chatId))
  await handoffFixture.store.setNoMemory(USER, true)
  assert.equal(handoffFixture.store.pendingHandoff(privateUser.chatId), null)
})
